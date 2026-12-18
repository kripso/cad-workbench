from io import BytesIO
import unittest
from unittest.mock import patch

from PIL import Image

from public_reference import download, reference


class PublicReferenceTests(unittest.TestCase):
    def test_only_public_https(self):
        for url in ('file:///etc/hosts', 'http://example.org/', 'https://user@example.org/',
                    'https://example.org:8080/'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                download(url)

    @patch('public_reference.create_connection')
    @patch('public_reference.getaddrinfo')
    def test_rejects_nonpublic_addresses_before_connecting(self, resolve, connect):
        for address in ('10.0.0.1', '100.80.1.1', '169.254.169.254', '192.168.3.15', '224.0.0.1'):
            resolve.return_value = [(None, None, None, None, (address, 443))]
            with self.subTest(address=address), self.assertRaises(ValueError):
                download('https://example.org/picture.jpg')
        connect.assert_not_called()

    @patch('public_reference.download')
    def test_product_photo(self, fetch):
        image = BytesIO()
        Image.new('RGB', (32, 24), 'blue').save(image, 'PNG')
        page = b'<meta property="og:image" content="/images/item.png">'
        fetch.side_effect = [('https://example.org/product', 'text/html', page),
                             ('https://example.org/images/item.png', 'image/png', image.getvalue())]
        self.assertTrue(reference('https://example.org/product').startswith('data:image/jpeg;base64,'))
        fetch.assert_called_with('https://example.org/images/item.png')
