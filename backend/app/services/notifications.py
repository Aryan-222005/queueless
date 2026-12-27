import uuid

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import AuditLog, Notification
from app.services.events import emit_user_event


def notify(
    db: Session,
    user_id: uuid.UUID,
    kind: str,
    title: str,
    message: str,
    *,
    link: str | None = None,
    dedupe_key: str | None = None,
) -> bool:
    """Insert a notification exactly once per (user, dedupe_key). Returns True if created.

    The unique constraint makes this safe for concurrent / retried Celery jobs.
    """
    stmt = (
        insert(Notification)
        .values(id=uuid.uuid4(), user_id=user_id, notification_type=kind, title=title, message=message,
                link=link, dedupe_key=dedupe_key)
        .on_conflict_do_nothing(constraint="uq_notification_dedupe")
        .returning(Notification.id)
    )
    created = db.execute(stmt).scalar_one_or_none()
    if created:
        emit_user_event(db, user_id, "notification", {"title": title, "message": message, "kind": kind, "link": link})
    return created is not None


def audit(db: Session, actor_id, organization_id, action: str, resource_type: str, resource_id=None, **meta) -> None:
    db.add(AuditLog(actor_id=actor_id, organization_id=organization_id, action=action, resource_type=resource_type,
                    resource_id=str(resource_id) if resource_id else None, audit_metadata=meta))
