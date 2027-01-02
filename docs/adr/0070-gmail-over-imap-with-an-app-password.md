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
and signs out, and so does each look for the Inbox, which only reads; nothing keeps a mailbox open. The mail packages are bundled, so only what is used
ships, and load when first used. A session reads the version of a mail that Gmail shows a
person: the HTML one where there is one, turned into text in one pass that leaves out what the
common ways of hiding text hide. A stranger could otherwise write words for an agent that the
owner never sees. The Inbox's AI gets the same version, without the older mails quoted in it.
Of a stylesheet only one thing is followed: `display: none` or `opacity: 0` on one class or id,
and only while no rule Koloft cannot place might show the words again. To lose words that people
see is worse than to let hidden ones through. So this narrows the gap and does not close it; what
a mail says is always marked as written by an outsider.
Changing or sending asks the owner each time, and what they allow is fixed before the box opens:
the ids of the mails, or the bytes of the mail. A saved draft goes out as the box showed it, or
not at all when it holds something the box cannot tell in words; only its date and its
Message-ID are new, as Gmail may take two mails with one Message-ID for the same mail. Archiving
takes the Inbox label off, and trashing is IMAP's MOVE into Trash. Koloft never marks a mail as
deleted, never sends EXPUNGE or CLOSE and never moves without MOVE, for which `imapflow` would
copy and delete: an owner's Gmail setting can turn any of these into deleting for good. A mail
is sent once and never tried again, and when Gmail had all of it but gave no answer, the session
hears that it may have been sent.
**Rejected**: The plain-text version of a mail first, which is shorter — nobody sees what it
says. OAuth — a review for Koloft, or a Google Cloud project for each person. The Gmail API with
an app password — it takes none. An MCP server for mail — the agent would hold the key, and
nothing would stand between it and sending. One open connection per mailbox — Google allows few
(GMAIL§1), and every Koloft, phone and mail program of the owner shares them. `html-to-text` —
it builds a tree and runs CSS selectors over it, and nested HTML made to be slow would stop
Koloft's window.
