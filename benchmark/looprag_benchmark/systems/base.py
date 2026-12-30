"""What the benchmark asks of a system: take the files, then answer."""

import json
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from http.cookies import SimpleCookie
from pathlib import Path
from typing import Protocol


@dataclass(frozen=True)
class Reply:
    answer: str
    #: The passages the system gave to its model, best first: `document` is the name of the file.
    passages: list[dict] = field(default_factory=list)
    #: The names of the files that the answer cites. None when the system does not say.
    cited: list[str] | None = None


#: How often to ask again when a system says that it is busy.
BUSY_ATTEMPTS = 20


class Refused(Exception):
    """The system answered with an error, and said why."""


class System(Protocol):
    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        """Stores and indexes the files of one language, and waits until they can be found.

        Returns the files that the system did not take, with its reason.
        """

    def ask(self, question: str, group: str) -> Reply: ...


def call(method: str, url: str, token: str | None, body: dict | None = None, file: Path | None = None,
         fields: dict[str, str] | None = None, timeout: float = 300, headers: dict[str, str] | None = None,
         file_field: str = "file") -> dict:
    """One JSON request, or a form when there is a file."""
    headers, content = {**({"authorization": f"Bearer {token}"} if token else {}), **(headers or {})}, None
    if file is not None:
        boundary = uuid.uuid4().hex
        headers["content-type"] = f"multipart/form-data; boundary={boundary}"
        parts = [f'--{boundary}\r\ncontent-disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
                 for name, value in (fields or {}).items()]
        parts.append(f'--{boundary}\r\ncontent-disposition: form-data; name="{file_field}"; filename="{file.name}"\r\n'
                     f"content-type: {TYPES[file.suffix]}\r\n\r\n".encode() + file.read_bytes() + b"\r\n")
        content = b"".join(parts) + f"--{boundary}--\r\n".encode()
    elif body is not None:
        headers["content-type"] = "application/json"
        content = json.dumps(body).encode()
    request = urllib.request.Request(url, content, headers, method=method)
    for attempt in range(1, BUSY_ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            if error.code != 429 or attempt == BUSY_ATTEMPTS:
                raise Refused(f"{error.code} {error.read()[:300].decode(errors='replace')}") from error
            time.sleep(min(int(error.headers.get("retry-after") or 2), 30))
    raise AssertionError("the last attempt returns or raises")


def log_in(url: str, content: dict, as_form: bool = False) -> dict[str, str]:
    """The cookies that a login page gives."""
    data = urllib.parse.urlencode(content) if as_form else json.dumps(content)
    kind = "application/x-www-form-urlencoded" if as_form else "application/json"
    request = urllib.request.Request(url, data.encode(), {"content-type": kind})
    with urllib.request.urlopen(request, timeout=60) as response:
        cookies = SimpleCookie()
        for header in response.headers.get_all("set-cookie") or []:
            cookies.load(header)
    return {name: cookie.value for name, cookie in cookies.items()}


TYPES = {
    ".md": "text/markdown",
    ".html": "text/html",
    ".txt": "text/plain",
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}
