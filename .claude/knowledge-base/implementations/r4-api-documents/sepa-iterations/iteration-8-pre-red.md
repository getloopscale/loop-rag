# SEPA — Iteration 8 (resumed) / Task T2.5 / Phase PRE-RED

**MODE:** TIGHT (self-SEPA — plan unambiguous, well-known OWASP A10 SSRF pattern)
**Verdict:** PROCEED

## Locked decisions before RED
1. **API:** `assertPublicUrl(rawUrl: string, resolver?: DnsResolver): Promise<URL>` — resolver default = `{resolve4, resolve6}` from `node:dns/promises`; tests inject a fake.
2. **CIDR check:** hand-rolled (no new dep — plan says "ipaddr.js OR hand-rolled"). Range tables:
   - IPv4 private: 127/8 (loopback) + 10/8 + 172.16-31 + 192.168/16 + 169.254/16 (link-local + AWS metadata) + 224-255 (multicast+reserved) + 0/8
   - IPv6 private: ::1 + fe80::/10 (link-local) + ff00::/8 (multicast) + fc00::/7 (unique-local)
3. **Error:** `UrlSafetyError` extends Error with `reason: string` discriminator + optional `detail` (for handler to map to 422 with structured response per T4.2 plan line 594).
4. **IP-literal short-circuit:** `node:net.isIP(hostname)` returns 4/6/0 — when nonzero, skip DNS and check the literal directly (covers tests 1+3+4+5; AWS metadata test 2 uses literal `169.254.169.254`).
5. **Mixed-public-private test 8:** fake resolver returns `['8.8.8.8', '192.168.1.1']` — assertPublicUrl must reject (ANY private IP = reject).
6. **DNS empty result:** if resolve4 + resolve6 both return [], throw `dns_no_records` (NOT a public URL by definition; defensive default).
7. **Scheme whitelist:** {http:, https:} via URL.protocol matching. Reject file:, javascript:, data: per test 6.

## Self-SEPA checklist for COMMIT phase
- JSDoc cites @see EC-1, OWASP A10, `node:dns/promises`, T4.2 caller path
- CIDR helper extracted (REFACTOR — plan declares "extract CIDR-check helper")
- No `any` leaks; `DnsResolver` interface typed
- ≤100 LoC AC
- No `Co-Authored-By:` trailer
