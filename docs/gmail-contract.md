# Gmail contract ledger

Measured facts about Gmail over IMAP (reading) and SMTP (sending) that Koloft depends on and
that **reading Koloft's own code cannot reveal**. Each entry says how it was established; a
disproven entry is corrected in place, never kept for history. Code cites a section with a
`// GMAIL§N` marker.

**How to read "how established"**: "measured" means on one real mailbox on 2026-12-28, with
`imapflow` 2.15: §1 to §4 by reading only, §5 by also sending and changing test mails made for
it. A bullet that names no date or method is inferred, not checked.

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
  signing in). For a mail added with `APPEND` the most is 35,651,584 bytes, as the server's
  `APPENDLIMIT` says (measured).
- A mail sent over SMTP shows up in Sent by itself, one copy, so Koloft adds none. An attached
  file arrived byte for byte; sending with a 300 KB file took 2.3 seconds (measured).
- A reply lands in the same conversation as the mail it answers (measured).
- Taking the `\Inbox` label off archives a mail: it stays in all mail, and adding the label puts
  it back in the inbox. Adding and removing `\Seen` marks it read and unread; four mails in one
  go took 1.7 seconds, finding them first included (measured).
- A new label may hold a space and an accented letter (measured).
- The server offers `MOVE`. A mail moved into the trash and out again keeps its labels and its
  Gmail id both ways (measured).
- A draft added with `APPEND` gets an id that the server tells at once. Fetched twice, it gives
  the same bytes, its `Bcc` line among them (measured).
- After Koloft sent a draft with a new Message-ID and moved the old one to the trash, there was
  one copy in Sent, none in Drafts, and the old draft in the trash (measured).
- Gmail does not remove a `Bcc` line for the sender: a mail sent with one still in it kept it in
  the sender's own copy (measured). What another person's copy looks like was not seen; that the
  line could reach them is inferred, not checked. So no mail may leave Koloft with one.
- A mail from a mailbox to itself is kept once, as the sent copy. Sent with hidden recipients but
  no `Bcc` line, that copy still has one: Gmail writes it at the very top, above `Return-Path` and
  `Received` (measured; a stand-in server showed that the mail Koloft hands over holds
  neither the line nor a hidden address).
- `imapflow` also gives a folder a role by its name alone: a label called "Archive" gets
  `\Archive`, with `specialUseSource` set to something else than `extension` (read in its code).
- Gmail's setting for what happens to a mail that is marked as deleted and expunged offers to
  archive it, to put it in the trash or to delete it for good. So neither command is safe
  (inferred, not checked).

## §6 Looking for the Inbox

- `after:` in a search takes a date, read as midnight in California, or seconds since 1970, which
  is exact (developers.google.com/workspace/gmail/api/guides/filtering, read 2026-12-29; written
  for Gmail's API, and that `X-GM-RAW` does the same is inferred, not checked).
- Google's page on its IMAP extensions shows the label of a draft as `\Drafts`
  (developers.google.com/workspace/gmail/imap/imap-extensions, read 2026-12-29). Koloft takes that,
  `\Draft` and the flag `\Draft` all as a draft.
- Gmail lets one Workspace account download 2,500 MB a day over IMAP
  (knowledge.workspace.google.com/admin/gmail/gmail-bandwidth-limits, read 2026-12-29).
- `imapflow` hands a body part fetched with `bodyParts` over as it came, still in base64 or
  quoted-printable, and names it by its number alone, without the `<0>` of a cut one. A search the
  server refuses gives `false`, not an error (read in its code).
- A first look at 500 conversations of 4 mails with 20 KB of HTML each downloaded 58 MB with 92
  commands: 29 seconds on a line with 0.2 seconds of delay and 8 MB a second, 51 seconds with 2 MB
  a second, and 86 seconds with 60 KB of HTML each. The next look took 8 commands and 2.6 seconds
  (measured 2026-12-29 on the stand-in server of the tests, not on Gmail).
- On Gmail itself, with one real mailbox: a first look at 500 conversations took 16 and 19 seconds
  in two runs, 14 to 17 of them for the texts, and every mail that `in:inbox` found had the label
  `\Inbox` (measured 2026-12-30).
- GitHub writes its notification mails from `notifications@github.com` (inferred, not checked). On
  a company's own GitHub server the sender is what its administrator set
  (docs.github.com/en/enterprise-server, "Email notification headers", read 2026-12-29), so Koloft
  takes any address at that server's name, and misses one at another name.

## Not tried yet

How a draft and a snoozed mail look in the all-mail folder, and a notice from GitHub: the mailbox
tried on 2026-12-30 showed none of them. Which error a hidden folder gives; and whether a `Bcc`
line left in a mail reaches the other recipients.
