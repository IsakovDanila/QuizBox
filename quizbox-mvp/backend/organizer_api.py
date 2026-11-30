from io import BytesIO
import ipaddress
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
import qrcode
import qrcode.image.svg

from .database import connection
from .quiz_api import _get_session

router = APIRouter(prefix="/api", tags=["organizer"])


@router.get("/sessions/{session_id}/qr")
def session_qr(
    session_id: int,
    base_url: str = Query(max_length=200),
) -> Response:
    """Encode a local participant link without contacting an external service."""
    try:
        address = urlsplit(base_url)
        hostname = address.hostname
        local = hostname == "localhost" or (
            hostname is not None and ipaddress.ip_address(hostname).is_private
        )
        port = address.port
        if (
            address.scheme not in ("http", "https")
            or not local
            or address.username is not None
            or address.password is not None
            or address.path not in ("", "/")
            or address.query
            or address.fragment
            or (port is not None and not 1 <= port <= 65535)
        ):
            raise ValueError
    except ValueError as exc:
        raise HTTPException(422, "Укажите локальный HTTP-адрес сервера.") from exc

    with connection() as conn:
        session = _get_session(conn, session_id)
        link = base_url.rstrip("/") + "/participant.html?" + urlencode(
            {"code": session["join_code"]}
        )
    image = qrcode.make(link, image_factory=qrcode.image.svg.SvgPathImage, border=4)
    output = BytesIO()
    image.save(output)
    return Response(
        output.getvalue(), media_type="image/svg+xml",
        headers={"Cache-Control": "no-store"},
    )
