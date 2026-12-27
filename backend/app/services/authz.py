"""Authorization helpers. Every check runs server-side; the UI only mirrors them."""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Forbidden, NotFound
from app.models import CounterAssignment, Department, OrganizationMembership, Queue, Service, ServiceCounter, User


def membership(db: Session, user: User, org_id: uuid.UUID) -> OrganizationMembership | None:
    return db.scalar(
        select(OrganizationMembership).where(
            OrganizationMembership.user_id == user.id,
            OrganizationMembership.organization_id == org_id,
            OrganizationMembership.status == "ACTIVE",
        )
    )


def require_admin(db: Session, user: User, org_id: uuid.UUID) -> None:
    m = membership(db, user, org_id)
    if not m or m.role != "ADMIN":
        raise Forbidden("You do not manage this organization.")


def require_staff_or_admin(db: Session, user: User, org_id: uuid.UUID) -> OrganizationMembership:
    m = membership(db, user, org_id)
    if not m:
        raise Forbidden("You are not a member of this organization.")
    return m


def org_id_for_queue(db: Session, queue_id: uuid.UUID) -> uuid.UUID:
    org_id = db.scalar(
        select(Department.organization_id)
        .join(Service, Service.department_id == Department.id)
        .join(Queue, Queue.service_id == Service.id)
        .where(Queue.id == queue_id)
    )
    if not org_id:
        raise NotFound("Queue not found.")
    return org_id


def org_id_for_counter(db: Session, counter_id: uuid.UUID) -> uuid.UUID:
    org_id = db.scalar(
        select(Department.organization_id)
        .join(ServiceCounter, ServiceCounter.department_id == Department.id)
        .where(ServiceCounter.id == counter_id)
    )
    if not org_id:
        raise NotFound("Counter not found.")
    return org_id


def require_counter_operator(db: Session, user: User, counter_id: uuid.UUID) -> None:
    """Staff must hold an active assignment for the counter; admins may operate any counter in their org."""
    org_id = org_id_for_counter(db, counter_id)
    m = require_staff_or_admin(db, user, org_id)
    if m.role == "ADMIN":
        return
    assigned = db.scalar(
        select(CounterAssignment.id).where(
            CounterAssignment.counter_id == counter_id,
            CounterAssignment.staff_id == user.id,
            CounterAssignment.assignment_status == "ACTIVE",
        )
    )
    if not assigned:
        raise Forbidden("You are not assigned to this counter.")


def require_queue_operator(db: Session, user: User, queue_id: uuid.UUID) -> uuid.UUID:
    org_id = org_id_for_queue(db, queue_id)
    m = require_staff_or_admin(db, user, org_id)
    if m.role != "ADMIN":
        assigned = db.scalar(
            select(CounterAssignment.id).where(
                CounterAssignment.queue_id == queue_id,
                CounterAssignment.staff_id == user.id,
                CounterAssignment.assignment_status == "ACTIVE",
            )
        )
        if not assigned:
            raise Forbidden("You are not assigned to this queue.")
    return org_id
