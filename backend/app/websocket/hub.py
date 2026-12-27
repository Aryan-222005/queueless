"""WebSocket gateway.

Each API process runs one Redis pattern subscription (ql:*) and fans events out
to its local sockets, so any instance can serve any client. Protocol:

  client → {"type":"auth","token":"<access JWT>"}     (must be first, within 5 s)
  server → {"type":"ready","user_id":...}
  client → {"type":"subscribe","queue_id":"..."} / {"type":"unsubscribe",...}
  server → {"type":"event","channel":"queue"|"user","event":{id,type,ts,data}}
  server → {"type":"ping"} every 25 s; client → {"type":"pong"}

The token is sent in a message rather than the URL so it never lands in access logs.
Queue channels carry only PII-free data (token numbers, counts); per-user channels
carry private updates and are only delivered to that user's sockets.
"""

import asyncio
import contextlib
import json
import logging
import uuid
from collections import defaultdict

import redis.asyncio as aioredis
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.core.security import decode_access_token
from app.models import Queue, User

log = logging.getLogger("queueless.ws")
router = APIRouter()


class Hub:
    def __init__(self) -> None:
        self.queue_subs: dict[str, set[WebSocket]] = defaultdict(set)
        self.user_socks: dict[str, set[WebSocket]] = defaultdict(set)
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._listen())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def _listen(self) -> None:
        while True:
            try:
                client = aioredis.from_url(get_settings().redis_url, decode_responses=True)
                pubsub = client.pubsub()
                await pubsub.psubscribe("ql:*")
                log.info("ws hub subscribed")
                async for msg in pubsub.listen():
                    if msg.get("type") != "pmessage":
                        continue
                    _, kind, ident = msg["channel"].split(":", 2)
                    targets = self.queue_subs.get(ident) if kind == "queue" else self.user_socks.get(ident)
                    if not targets:
                        continue
                    frame = json.dumps({"type": "event", "channel": kind, "event": json.loads(msg["data"])})
                    for ws in list(targets):
                        with contextlib.suppress(Exception):
                            await ws.send_text(frame)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # Redis down: retry; clients fall back to REST polling
                log.warning("ws hub lost redis: %s", exc.__class__.__name__)
                await asyncio.sleep(2)

    def drop(self, ws: WebSocket) -> None:
        for subs in (*self.queue_subs.values(), *self.user_socks.values()):
            subs.discard(ws)


hub = Hub()


def _auth(token: str) -> str | None:
    uid = decode_access_token(token)
    if not uid:
        return None
    with SessionLocal() as db:
        u = db.get(User, uid)
        return str(u.id) if u and u.account_status == "ACTIVE" else None


def _queue_exists(qid: str) -> bool:
    try:
        key = uuid.UUID(qid)
    except ValueError:
        return False
    with SessionLocal() as db:
        return db.get(Queue, key) is not None


@router.websocket("/api/v1/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    try:
        first = json.loads(await asyncio.wait_for(ws.receive_text(), timeout=5))
        user_id = await asyncio.to_thread(_auth, first.get("token", "")) if first.get("type") == "auth" else None
    except (TimeoutError, json.JSONDecodeError, WebSocketDisconnect):
        user_id = None
    if not user_id:
        with contextlib.suppress(Exception):
            await ws.close(code=4401, reason="unauthorized")
        return
    hub.user_socks[user_id].add(ws)
    await ws.send_text(json.dumps({"type": "ready", "user_id": user_id}))

    async def heartbeat():
        while True:
            await asyncio.sleep(25)
            await ws.send_text('{"type":"ping"}')

    hb = asyncio.create_task(heartbeat())
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            qid = str(msg.get("queue_id", ""))
            if msg.get("type") == "subscribe" and len(hub.queue_subs) < 10_000:
                if await asyncio.to_thread(_queue_exists, qid):
                    hub.queue_subs[qid].add(ws)
                    await ws.send_text(json.dumps({"type": "subscribed", "queue_id": qid}))
            elif msg.get("type") == "unsubscribe":
                hub.queue_subs.get(qid, set()).discard(ws)
    except (WebSocketDisconnect, json.JSONDecodeError, RuntimeError):
        pass
    finally:
        hb.cancel()
        hub.drop(ws)
