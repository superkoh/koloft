# Gmail contract ledger

Measured facts about Gmail over IMAP (reading) and SMTP (sending) that Koloft depends on and
that **reading Koloft's own code cannot reveal**. Each entry says how it was established; a
disproven entry is corrected in place, never kept for history. Code cites a section with a
`// GMAIL§N` marker.

**How to read "how established"**: "measured" means on one real mailbox, signed in to and read,
never changed, on 2026-12-28, with `imapflow` 2.15. A bullet that names no date or method is
inferred, not checked.

## §1 Signing in

- An app password signs in to both `imap.gmail.com:993` and `smtp.gmail.com:465` (measured).
  Connecting to IMAP and listing the folders took about 0.5 seconds.
- An app password is 16 characters long, is shown once, needs 2-Step Verification, and stops
  working when the owner changes the Google password (support.google.com/accounts/answer/185833,
  read 2026-12-28). It is lowercase letters, shown in groups of four with spaces that do not
  count (inferred, not checked).
- One account takes up to 15 mail programs at a time; more give "Too many simultaneous
  connections" (support.google.com/mail/answer/7126229, read 2026-12-28).

## §2 Folders

- The folders for all mail, trash, drafts, sent and spam carry their role (`\All`, `\Trash`,
  `\Drafts`, `\Sent`, `\Junk`), so no code needs their names, which follow the account's
  language (roles measured, the language inferred).
- The owner can hide a folder from mail programs in Gmail's settings (Labels, "Show in IMAP").
  It is then missing from the list (inferred, not checked).

## §3 Searching and reading

- `X-GM-RAW` takes the words of Gmail's own search box. `X-GM-MSGID` finds a mail again by the
  id Gmail gave it, `X-GM-THRID` its whole conversation, and `X-GM-LABELS` lists its labels.
  Each took 0.05 to 0.2 seconds (measured).
- A search in the all-mail folder never finds spam, not even with `in:spam`: it gave 0 mails
  while the spam folder held some (measured). Spam has to be searched in its own folder. The
  trash was empty then, so the same is inferred for it.
- Fetching a body with `BODY.PEEK` from a folder opened read-only leaves the mail unread
  (measured).

## §4 Errors

- A wrong app password gives the IMAP response code `AUTHENTICATIONFAILED` (measured). SMTP
  answers 535 "Username and Password not accepted" (support.google.com/mail/answer/3726730, read
  2026-12-28).
- SMTP answers 454 for too many sign-ins or a passing problem at Google, and 534 when the owner
  has to sign in with a browser first, or typed the account's own password (same page). On IMAP,
  too many connections give a plain `NO` without `AUTHENTICATIONFAILED` (inferred, not checked).
  None of these says the app password is wrong.

## §5 Sending and changing

- `smtp.gmail.com` says `SIZE 35882577` and `RCPTMAX=100`: the most bytes of one whole mail, with
  attachments already turned into text, and the most recipients (measured 2026-12-28, without
  signing in). For a mail added with `APPEND` the most is taken to be 35,651,584 bytes (inferred,
  not checked).
- `imapflow` also gives a folder a role by its name alone: a label called "Archive" gets
  `\Archive`, with `specialUseSource` set to something else than `extension` (read in its code).
- Gmail's setting for what happens to a mail that is marked as deleted and expunged offers to
  archive it, to put it in the trash or to delete it for good. So neither command is safe
  (inferred, not checked).

## Not tried yet

Whether taking the `\Inbox` label off archives a mail; whether labels survive a move into and
out of the trash; adding a draft with `APPEND`; whether a mail sent over SMTP shows up in Sent
by itself; whether Gmail removes a `Bcc` line from a mail sent as it is; and which error a
hidden folder gives.
