# 0070 Gmail is reached over IMAP and SMTP with an app password

**Constraint**: OAuth, Google's own way in, needs a Google Cloud project. For reading mail
Google wants to verify the app, with a security assessment every 12 months, and until then lets
in 100 listed people whose sign-in ends after seven days. An app password needs none of that,
but it opens the whole mailbox and cannot be narrowed.
**Decision**: the owner chose no Google Cloud and no OAuth. They make an app password on
Google's page and paste it into Koloft. Koloft reads over IMAP with Gmail's extensions (GMAIL§3)
and, to send, signs in over SMTP; connecting tries both, so a mailbox that connects can do both.
The key can do more than an agent may, so the limits are Koloft's: an agent never sees the key
and reaches a mailbox only through `koloft gmail`. Reading opens a folder read-only and fetches
with `BODY.PEEK`, so it cannot mark a mail as read. Each command signs in, does its one thing
and signs out; nothing keeps a mailbox open. The mail packages are bundled, so only what is used
ships, and load when first used. HTML becomes text in one pass that leaves out what a person
would not see, since a stranger can hide words for an agent there.
**Rejected**: OAuth — a review for Koloft, or a Google Cloud project for each person. The Gmail
API with an app password — it takes none. An MCP server for mail — the agent would hold the key,
and nothing would stand between it and sending. One open connection per mailbox — Google allows
few (GMAIL§1), and every Koloft, phone and mail program of the owner shares them. `html-to-text`
— it builds a tree and runs CSS selectors over it, and nested HTML made to be slow would stop
Koloft's window.
