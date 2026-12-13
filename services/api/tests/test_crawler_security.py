import unittest
from unittest.mock import patch
from app.crawler import _validate_url, _parse_rss

class CrawlerTests(unittest.TestCase):
    def test_reject_non_https_and_unapproved(self):
        for url in ("http://www.bbc.com", "https://localhost", "https://127.0.0.1", "https://bbc.com.invalid", "https://user@www.bbc.com"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                _validate_url(url)
    def test_reject_private_resolution(self):
        with patch("app.crawler.socket.getaddrinfo", return_value=[(None,None,None,None,("127.0.0.1",443))]):
            with self.assertRaises(ValueError):
                _validate_url("https://www.bbc.com")
    def test_feed_cannot_fetch_arbitrary_url(self):
        with self.assertRaises(ValueError):
            _parse_rss("https://www.bbc.com")
    def test_parse_feed_bytes(self):
        feed = b'<rss version="2.0"><channel><title>Test</title><item><title>Article</title><link>https://www.bbc.com/news/test</link></item></channel></rss>'
        self.assertEqual(_parse_rss(feed)[0]["title"], "Article")

if __name__ == "__main__":
    unittest.main()
