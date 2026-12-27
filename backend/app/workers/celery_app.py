from celery import Celery

from app.core.config import get_settings

celery_app = Celery("queueless", broker=get_settings().celery_broker_url, include=["app.workers.tasks"])
celery_app.conf.update(
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    timezone="UTC",
    beat_schedule={
        "sweep-no-shows": {"task": "app.workers.tasks.sweep_no_shows", "schedule": 30.0},
        "arrival-reminders": {"task": "app.workers.tasks.arrival_reminders", "schedule": 60.0},
        "reconcile-redis": {"task": "app.workers.tasks.reconcile_redis", "schedule": 60.0},
        "expire-stale-tokens": {"task": "app.workers.tasks.expire_stale_tokens", "schedule": 300.0},
    },
)
