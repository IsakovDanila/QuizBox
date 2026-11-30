from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from .network import resolve_startup_addresses
from .quiz_api import router as quiz_router
from .gameplay_api import router as gameplay_router
from .organizer_api import router as organizer_router

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

@asynccontextmanager
async def lifespan(app: FastAPI):
    addresses, source = await asyncio.to_thread(resolve_startup_addresses)
    app.state.advertised_ips = addresses
    app.state.address_source = source
    if addresses:
        for address in addresses:
            print(f"QuizBox доступен в локальной сети: http://{address}:8000")
        print(f"IP-адрес получен: {source}.")
    else:
        print("LAN-IP не настроен; сервер всё равно запускается.")
    yield


app = FastAPI(
    title="QuizBox local HTTP server",
    description="Локальный сервер: автоопределение IP, ручной fallback и игровые маршруты.",
    version="0.2.0",
    lifespan=lifespan,
)

app.include_router(quiz_router)
app.include_router(gameplay_router)
app.include_router(organizer_router)


@app.get("/organizer", include_in_schema=False)
async def organizer() -> RedirectResponse:
    return RedirectResponse(url="/organizer.html")

@app.get("/", include_in_schema=False)
async def root() -> RedirectResponse:
    return RedirectResponse(url="/participant.html")


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "quizbox"}


@app.get("/api/network")
async def network_info() -> dict[str, Any]:
    addresses = getattr(app.state, "advertised_ips", [])
    return {
        "addresses": addresses,
        "port": 8000,
        "base_urls": [f"http://{address}:8000" for address in addresses],
        "source": getattr(app.state, "address_source", "unavailable"),
    }


if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
