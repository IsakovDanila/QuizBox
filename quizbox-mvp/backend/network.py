from __future__ import annotations

import ipaddress
import os
import socket
import sys
from collections.abc import Callable


def local_ipv4_addresses() -> list[str]:
    """Best-effort detection of private IPv4 addresses on the host's LAN."""
    addresses: set[str] = set()

    # UDP connect asks the OS to select a route/interface; no packet is sent.
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("192.0.2.1", 9))
            candidate = ipaddress.ip_address(sock.getsockname()[0])
            if candidate.is_private and not candidate.is_loopback and not candidate.is_link_local:
                addresses.add(str(candidate))
        finally:
            sock.close()
    except OSError:
        pass

    try:
        for item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            candidate = ipaddress.ip_address(item[4][0])
            if candidate.is_private and not candidate.is_loopback and not candidate.is_link_local:
                addresses.add(str(candidate))
    except OSError:
        pass

    return sorted(addresses)


def validate_ipv4(value: str) -> str:
    """Validate a private IPv4 address suitable for advertising QuizBox on a LAN."""
    try:
        address = ipaddress.ip_address(value.strip())
    except ValueError as exc:
        raise ValueError("Введите корректный IPv4-адрес, например 192.168.1.25.") from exc

    if not isinstance(address, ipaddress.IPv4Address):
        raise ValueError("Нужен IPv4-адрес.")
    if (
        not address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_unspecified
        or address.is_multicast
    ):
        raise ValueError(
            "Укажите частный IPv4-адрес интерфейса локальной сети, "
            "например 192.168.1.25."
        )
    return str(address)


def resolve_startup_addresses(
    *,
    input_fn: Callable[[str], str] | None = None,
    output_fn: Callable[[str], object] = print,
) -> tuple[list[str], str]:
    """Use a configured IP, auto-detection, or a console prompt as fallback."""
    override = os.getenv("QUIZBOX_HOST_IP", "").strip()
    if override:
        return [validate_ipv4(override)], "manual"

    detected = local_ipv4_addresses()
    if detected:
        return detected, "auto"

    # Avoid hanging when launched as a non-interactive service.
    if input_fn is None and sys.stdin.isatty():
        input_fn = input
    if input_fn is None:
        return [], "unavailable"

    while True:
        value = input_fn(
            "Не удалось определить IP автоматически. Введите IPv4 ноутбука "
            "(Enter — запустить без LAN-адреса): "
        ).strip()
        if not value:
            return [], "unavailable"
        try:
            return [validate_ipv4(value)], "manual"
        except ValueError as exc:
            output_fn(str(exc))
