from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: Literal["development", "test", "production"] = "development"
    database_url: str = "postgresql+psycopg://queueless:queueless@localhost:5432/queueless"
    redis_url: str = "redis://localhost:6379/0"
    celery_broker_url: str = "redis://localhost:6379/1"

    jwt_secret: str = "dev-only-change-me-please-32-bytes-minimum"
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 15
    refresh_token_days: int = 14
    cookie_secure: bool = False

    cors_origins: str = "http://localhost:5173,http://localhost:8080"

    # simulation | osrm_public | osrm_self
    routing_provider: Literal["simulation", "osrm_public", "osrm_self"] = "simulation"
    osrm_public_url: str = "https://router.project-osrm.org"
    osrm_self_url: str = "http://osrm:5000"
    osrm_self_profiles: str = "driving"
    routing_timeout_seconds: float = 6.0
    routing_cache_seconds: int = 300

    rate_limit_enabled: bool = True

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
