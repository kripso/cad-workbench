"""Read one public HTTPS reference without giving workspace scripts network access."""

import base64
from html.parser import HTMLParser
from http.client import HTTPSConnection
from io import BytesIO
from ipaddress import ip_address
from socket import AF_INET, SOCK_STREAM, create_connection, getaddrinfo
import ssl
import sys
from urllib.parse import urljoin, urlsplit

from PIL import Image, ImageOps


class PreviewImage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.url = None

    def handle_starttag(self, tag, attrs):
        if tag != "meta" or self.url:
            return
        attrs = dict(attrs)
        if (attrs.get("property") or attrs.get("name")) in {
            "og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src",
        }:
            self.url = attrs.get("content")


class PublicConnection(HTTPSConnection):
    def connect(self):
        # Connect to the checked address, retaining the hostname for TLS and Host.
        addresses = getaddrinfo(self.host, 443, AF_INET, SOCK_STREAM)
        address = ip_address(addresses[0][4][0])
        if not address.is_global or address.is_multicast or address.is_reserved:
            raise ValueError("Non-public address")
        sock = create_connection((str(address), 443), timeout=self.timeout)
        self.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)


def download(url):
    for _ in range(5):
        parts = urlsplit(url)
        if (parts.scheme != "https" or not parts.hostname or parts.port not in (443, None)
                or parts.username is not None or len(url) > 4096 or "\\" in url):
            raise ValueError("Expected a public HTTPS link")
        connection = PublicConnection(parts.hostname, timeout=6)
        try:
            target = parts.path or "/"
            if parts.query:
                target += "?" + parts.query
            connection.request("GET", target, headers={"User-Agent": "FormCAD/1.0", "Accept": "image/*, text/html"})
            response = connection.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                url = urljoin(url, response.headers["Location"])
                continue
            if response.status != 200:
                raise ValueError(f"HTTP {response.status}")
            mime = response.headers.get_content_type()
            if mime != "text/html" and not mime.startswith("image/"):
                raise ValueError("Expected a page or image")
            limit = 2_000_000 if mime == "text/html" else 10_000_000
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError("Reference too large")
            return url, mime, data
        finally:
            connection.close()
    raise ValueError("Too many redirects")


def reference(url):
    url, mime, data = download(url)
    if mime == "text/html":
        parser = PreviewImage()
        parser.feed(data.decode("utf8", errors="replace"))
        if not parser.url:
            raise ValueError("No preview image")
        _, _, data = download(urljoin(url, parser.url))
    with Image.open(BytesIO(data), formats=["JPEG", "PNG", "WEBP", "GIF"]) as image:
        if image.width * image.height > 24000000:
            raise ValueError("Reference dimensions too large")
        image.thumbnail((1600, 1600))
        rgb = ImageOps.exif_transpose(image).convert("RGBA")
        output = Image.new("RGB", rgb.size, "white")
        output.paste(rgb, mask=rgb.getchannel("A"))
        buf = BytesIO()
        output.save(buf, format="JPEG", quality=88)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


if __name__ == "__main__":
    print(reference(sys.stdin.read(4097).strip()))
