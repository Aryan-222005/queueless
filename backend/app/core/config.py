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

    # osrm_public (default for real venues) | osrm_self | simulation (demo/tests only)
    routing_provider: Literal["simulation", "osrm_public", "osrm_self"] = "osrm_public"
    # Separate FOSSGIS OSRM endpoints for genuine driving / walking / cycling road & path networks
    osrm_driving_url: str = "https://routing.openstreetmap.de/routed-car"
    osrm_walking_url: str = "https://routing.openstreetmap.de/routed-foot"
    osrm_cycling_url: str = "https://routing.openstreetmap.de/routed-bike"
    osrm_self_url: str = "http://osrm:5000"
    osrm_self_profiles: str = "driving"
    routing_timeout_seconds: float = 8.0
    routing_cache_seconds: int = 300

    # OpenStreetMap Overpass & Nominatim (free, policy-compliant, cached)
    overpass_urls: str = (
        "https://overpass.kumi.systems/api/interpreter,"
        "https://overpass.openstreetmap.fr/api/interpreter,"
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter,"
        "https://overpass-api.de/api/interpreter"
    )
    nominatim_url: str = "https://nominatim.openstreetmap.org"
    wikidata_url: str = "https://www.wikidata.org/w/api.php"
    osm_user_agent: str = "QueueLess/1.0 (+https://github.com/Aryan-222005/queueless)"
    places_cache_seconds: int = 600

    # Private verification document storage (never exposed as static files)
    upload_dir: str = "/app/private_uploads"
    max_upload_mb: int = 5

    rate_limit_enabled: bool = True

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def overpass_url_list(self) -> list[str]:
        return [u.strip() for u in self.overpass_urls.split(",") if u.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
