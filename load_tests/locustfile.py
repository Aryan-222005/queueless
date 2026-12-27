"""Locust load-test scenarios for QueueLess.

Run locally against http://localhost:8000:
    locust -f load_tests/locustfile.py --host http://localhost:8000 --headless -u 30 -r 5 -t 30s
"""

import uuid
from locust import HttpUser, between, task


class CustomerUser(HttpUser):
    wait_time = between(0.5, 2.0)

    def on_start(self):
        email = f"load-{uuid.uuid4().hex[:10]}@example.com"
        r = self.client.post(
            "/api/v1/auth/register",
            json={"full_name": "Load Tester", "email": email, "password": "Password123!"},
        )
        if r.status_code == 201:
            self.headers = {"Authorization": f"Bearer {r.json()['access_token']}"}
        else:
            self.headers = {}
        self.queue_ids = []
        orgs = self.client.get("/api/v1/organizations")
        if orgs.status_code == 200:
            for o in orgs.json().get("items", []):
                for s in o.get("services", []):
                    self.queue_ids.append(s["queue_id"])

    @task(4)
    def browse_organizations(self):
        self.client.get("/api/v1/organizations", params={"sort": "wait"})

    @task(2)
    def join_check_and_cancel(self):
        if not self.headers or not self.queue_ids:
            return
        qid = self.queue_ids[0]
        r = self.client.post(
            "/api/v1/tokens",
            json={"queue_id": qid},
            headers=self.headers | {"Idempotency-Key": uuid.uuid4().hex},
            name="/api/v1/tokens [join]",
        )
        if r.status_code == 201:
            tid = r.json()["id"]
            self.client.get(f"/api/v1/tokens/{tid}", headers=self.headers, name="/api/v1/tokens/:id")
            self.client.post(f"/api/v1/tokens/{tid}/cancel", headers=self.headers, name="/api/v1/tokens/:id/cancel")
