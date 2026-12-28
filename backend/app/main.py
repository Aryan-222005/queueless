import logging
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.api.v1 import admin, auth, claims, discovery, me, staff, superadmin, tokens
from app.core.config import get_settings
from app.core.db import SessionLocal, engine
from app.core.errors import AppError, app_error_handler, unhandled_error_handler, validation_error_handler
from app.core.logging import configure_logging
from app.infrastructure.redis_client import safe
from app.websocket.hub import hub
from app.websocket.hub import router as ws_router

configure_logging()
log = logging.getLogger("queueless.api")


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Rebuild Redis queue indexes from PostgreSQL on startup (covers Redis restarts / flushes).
    try:
        from app.workers.tasks import reconcile_redis

        log.info("redis reconcile on startup: %s queues", reconcile_redis())
    except Exception:
        log.exception("startup reconcile failed (continuing; DB fallback active)")
    hub.start()
    yield
    await hub.stop()


settings = get_settings()
app = FastAPI(
    title="QueueLess API",
    version="1.0.0",
    description="Location-aware queue & arrival management. All waiting and travel times are estimates.",
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Requested-With"],
)
app.add_exception_handler(AppError, app_error_handler)
app.add_exception_handler(RequestValidationError, validation_error_handler)
app.add_exception_handler(Exception, unhandled_error_handler)


@app.middleware("http")
async def request_log(request: Request, call_next):
    rid = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
    start = time.perf_counter()
    response = await call_next(request)
    # Path only — query strings may contain coordinates and are deliberately not logged.
    log.info("request", extra={"rid": rid, "method": request.method, "path": request.url.path,
                               "status": response.status_code, "ms": round((time.perf_counter() - start) * 1000, 1)})
    response.headers["X-Request-ID"] = rid
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


for r in (auth.router, discovery.router, claims.router, superadmin.router, tokens.router, me.router, staff.router, admin.router):
    app.include_router(r, prefix="/api/v1")
app.include_router(ws_router)


@app.get("/api/health", tags=["health"])
def health():
    db_ok = True
    try:
        with SessionLocal() as db:
            db.execute(text("SELECT 1"))
    except Exception:
        db_ok = False
    redis_ok = bool(safe(lambda r: r.ping(), default=False))
    return {"status": "ok" if db_ok else "degraded", "database": db_ok, "redis": redis_ok,
            "routing_provider": settings.routing_provider}


__all__ = ["app", "engine"]
