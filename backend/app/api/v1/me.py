import uuid
from datetime import UTC, datetime

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError

from app.api.deps import DB, CurrentUser
from app.api.v1.auth import user_payload
from app.core.errors import NotFound
from app.models import Department, Favourite, Notification, NotificationPreference, Organization, Queue, Service, Token

router = APIRouter(prefix="/me", tags=["me"])


class ProfileIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    phone: str | None = Field(None, max_length=32, pattern=r"^[0-9+\-\s()]*$")


class PrefsIn(BaseModel):
    turn_approaching: bool
    departure_reminders: bool
    browser_notifications: bool


@router.patch("/profile")
def update_profile(body: ProfileIn, user: CurrentUser, db: DB):
    user.full_name = body.full_name.strip()
    user.phone = body.phone or None
    db.commit()
    return user_payload(db, user)


@router.get("/preferences")
def get_prefs(user: CurrentUser, db: DB):
    p = db.get(NotificationPreference, user.id) or NotificationPreference(user_id=user.id)
    return {"turn_approaching": p.turn_approaching is not False, "departure_reminders": p.departure_reminders is not False,
            "browser_notifications": bool(p.browser_notifications)}


@router.put("/preferences")
def put_prefs(body: PrefsIn, user: CurrentUser, db: DB):
    p = db.get(NotificationPreference, user.id)
    if not p:
        p = NotificationPreference(user_id=user.id)
        db.add(p)
    p.turn_approaching, p.departure_reminders, p.browser_notifications = (
        body.turn_approaching, body.departure_reminders, body.browser_notifications)
    db.commit()
    return body


def _service_rows(db, service_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict]:
    if not service_ids:
        return {}
    rows = db.execute(
        select(Service, Department, Organization, Queue.id)
        .join(Department, Department.id == Service.department_id)
        .join(Organization, Organization.id == Department.organization_id)
        .join(Queue, Queue.service_id == Service.id)
        .where(Service.id.in_(service_ids))
    ).all()
    return {s.id: {"service_id": str(s.id), "name": s.name, "department": d.name, "organization": o.name,
                   "organization_type": o.organization_type, "queue_id": str(qid), "timezone": o.timezone}
            for s, d, o, qid in rows}


@router.get("/shortcuts")
def shortcuts(user: CurrentUser, db: DB):
    """Favourites + recently used services, for one-tap repeat booking."""
    fav_ids = db.scalars(select(Favourite.service_id).where(Favourite.user_id == user.id)
                         .order_by(Favourite.created_at.desc())).all()
    recent_rows = db.execute(
        select(Service.id, func.max(Token.created_at).label("last"))
        .join(Queue, Queue.service_id == Service.id).join(Token, Token.queue_id == Queue.id)
        .where(Token.user_id == user.id).group_by(Service.id).order_by(func.max(Token.created_at).desc()).limit(5)
    ).all()
    recent_ids = [r[0] for r in recent_rows]
    info = _service_rows(db, list({*fav_ids, *recent_ids}))
    return {"favourites": [info[i] for i in fav_ids if i in info],
            "recent": [info[i] | {"last_used": last} for i, last in recent_rows if i in info]}


@router.put("/favourites/{service_id}", status_code=204)
def add_favourite(service_id: uuid.UUID, user: CurrentUser, db: DB):
    if not db.get(Service, service_id):
        raise NotFound("Service not found.")
    try:
        db.add(Favourite(user_id=user.id, service_id=service_id))
        db.commit()
    except IntegrityError:
        db.rollback()  # already a favourite → idempotent


@router.delete("/favourites/{service_id}", status_code=204)
def remove_favourite(service_id: uuid.UUID, user: CurrentUser, db: DB):
    fav = db.scalar(select(Favourite).where(Favourite.user_id == user.id, Favourite.service_id == service_id))
    if fav:
        db.delete(fav)
        db.commit()


@router.get("/notifications")
def notifications(user: CurrentUser, db: DB, limit: int = 30, before: datetime | None = None):
    limit = min(max(limit, 1), 100)
    stmt = select(Notification).where(Notification.user_id == user.id)
    if before:
        stmt = stmt.where(Notification.created_at < before)
    rows = db.scalars(stmt.order_by(Notification.created_at.desc()).limit(limit)).all()
    unread = db.scalar(select(func.count()).select_from(Notification)
                       .where(Notification.user_id == user.id, Notification.read_at.is_(None)))
    return {"unread": unread, "items": [
        {"id": str(n.id), "type": n.notification_type, "title": n.title, "message": n.message, "link": n.link,
         "read": n.read_at is not None, "created_at": n.created_at} for n in rows]}


@router.post("/notifications/read", status_code=204)
def mark_read(user: CurrentUser, db: DB, ids: list[uuid.UUID] | None = None):
    stmt = update(Notification).where(Notification.user_id == user.id, Notification.read_at.is_(None))
    if ids:
        stmt = stmt.where(Notification.id.in_(ids))
    db.execute(stmt.values(read_at=datetime.now(UTC)))
    db.commit()


class DeleteNotificationsIn(BaseModel):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=200)


@router.delete("/notifications/{notif_id}", status_code=204)
def delete_notification(notif_id: uuid.UUID, user: CurrentUser, db: DB):
    n = db.scalar(select(Notification).where(Notification.id == notif_id, Notification.user_id == user.id))
    if not n:
        raise NotFound("Notification not found.")
    db.delete(n)
    db.commit()


@router.post("/notifications/delete-bulk")
def delete_notifications_bulk(body: DeleteNotificationsIn, user: CurrentUser, db: DB):
    from sqlalchemy import delete

    res = db.execute(
        delete(Notification).where(Notification.user_id == user.id, Notification.id.in_(body.ids))
    )
    db.commit()
    return {"deleted": res.rowcount or 0}


@router.delete("/notifications")
def delete_all_notifications(user: CurrentUser, db: DB):
    from sqlalchemy import delete

    res = db.execute(delete(Notification).where(Notification.user_id == user.id))
    db.commit()
    return {"deleted": res.rowcount or 0}

