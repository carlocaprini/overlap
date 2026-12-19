# Homepage design references for #84

Three approved conceptual mockups, stored as lossless Base64-encoded PNG files so they can be retrieved from the public Git repository without visiting a production site. They use synthetic product data. These are visual design references, not verified screenshots of the running product.

From a checkout of this branch, reconstruct them locally:

```sh
for f in design/homepage-84/*.png.base64; do base64 -d "$f" > "${f%.base64}"; done
sha256sum design/homepage-84/*.png
```

Expected PNG SHA-256:

```
2978708d911b0b604c4133395039f8e285017ad3ae3af8f3ba903776b64c45ef  design/homepage-84/01-hero.png
0a968611dc997175770237e0e4e7650bbc31a3c4e580f04cbfc9f3945b32f02e  design/homepage-84/02-invitations.png
ac4ffe08867ab76009f86e0ac196b735b96c7c5eb13f498ea05de3d633ca7257  design/homepage-84/03-guests-agent-contact.png
```

The second image's introductory invitation counter says 10 while showing 12 times. Its Control Center screenshot is illustrative, not the actual UI. Dates displayed with dashes are illustrative. Do not copy these inaccuracies: use the actual locally rendered synthetic fixtures and the detailed guidance in #84. The business CTA in the third image is conceptual; use only the destination described in the issue.

This branch holds references only; it is not the implementation and does not change the homepage.
