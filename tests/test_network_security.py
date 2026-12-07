import ipaddress
import socket
import unittest
import urllib.request
from unittest.mock import Mock, patch

import network


def _record(address, family=None):
    parsed = ipaddress.ip_address(address)
    family = family or (socket.AF_INET6 if parsed.version == 6 else socket.AF_INET)
    sockaddr = (address, 443, 0, 0) if family == socket.AF_INET6 else (address, 443)
    return (family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", sockaddr)


class NetworkDestinationPolicyTests(unittest.TestCase):
    def test_public_ipv4_and_ipv6_addresses_are_accepted(self):
        with patch("network.socket.getaddrinfo", return_value=[
            _record("93.184.216.34"),
            _record("2606:4700:4700::1111"),
        ]):
            addresses = network._resolve_public_addresses("public.example", 443)
        self.assertEqual(len(addresses), 2)

    def test_private_loopback_link_local_and_reserved_destinations_are_rejected(self):
        for address in (
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
        ):
            with self.subTest(address=address), patch(
                "network.socket.getaddrinfo", return_value=[_record(address)]
            ):
                with self.assertRaises(network.NetworkError):
                    network._resolve_public_addresses("blocked.example", 443)

    def test_mixed_public_and_private_dns_answers_are_rejected(self):
        with patch("network.socket.getaddrinfo", return_value=[
            _record("93.184.216.34"),
            _record("10.0.0.5"),
        ]):
            with self.assertRaises(network.NetworkError):
                network._resolve_public_addresses("mixed.example", 443)

    def test_dns_failure_is_reported_as_network_error(self):
        with patch("network.socket.getaddrinfo", side_effect=socket.gaierror("unavailable")):
            with self.assertRaises(network.NetworkError):
                network._resolve_public_addresses("missing.example", 443)

    def test_connection_uses_pinned_sockaddr_without_a_second_dns_lookup(self):
        fake_socket = Mock()
        with patch("network.socket.socket", return_value=fake_socket) as socket_factory, patch(
            "network.socket.getaddrinfo", side_effect=AssertionError("DNS must not be repeated")
        ):
            result = network._connect_pinned_socket(
                "public.example", 443, 5, None,
                [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, ("93.184.216.34", 443))]
            )
        self.assertIs(result, fake_socket)
        socket_factory.assert_called_once_with(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)
        fake_socket.connect.assert_called_once_with(("93.184.216.34", 443))

    def test_redirect_to_loopback_is_rejected_before_following(self):
        request = urllib.request.Request("https://public.example/start")
        handler = network._SafeRedirectHandler()
        with patch("network.socket.getaddrinfo", return_value=[_record("127.0.0.1")]):
            with self.assertRaises(network.NetworkError):
                handler.redirect_request(
                    request, None, 302, "Found", {}, "http://127.0.0.1/admin"
                )

    def test_cross_origin_redirect_drops_sensitive_headers_and_pins_destination(self):
        request = urllib.request.Request("https://public.example/start")
        request.add_header("Authorization", "Bearer secret")
        request.add_header("Cookie", "session=secret")
        handler = network._SafeRedirectHandler()
        with patch("network.socket.getaddrinfo", return_value=[_record("93.184.216.34")]):
            redirected = handler.redirect_request(
                request, None, 302, "Found", {}, "https://cdn.example/file"
            )
        self.assertIsNotNone(redirected)
        self.assertIsNone(redirected.get_header("Authorization"))
        self.assertIsNone(redirected.get_header("Cookie"))
        self.assertEqual(
            redirected._pstudio_pinned_addresses[0][3],
            ("93.184.216.34", 443)
        )

    def test_initial_url_only_accepts_http_and_https_without_embedded_credentials(self):
        for url in (
            "file:///etc/passwd",
            "ftp://public.example/file",
            "https://user:pass@public.example/",
            "http://",
        ):
            with self.subTest(url=url):
                with self.assertRaises(network.NetworkError):
                    network._validate_url(url)


if __name__ == "__main__":
    unittest.main()
