# 0021 `app.close()` in e2e waits for the close only when the quit approval got through, from the page or else from main

**Constraint**: main quits inside the approval's own handler. A Playwright page whose
renderer crashed refuses every later call, even once Koloft has reloaded the window
(platform ledger §18), and a quit nobody approved asks "Quit Koloft?" while a session
works, which no test answers.
**Decision**: start waiting for the close event before sending the approval. Send it from
the page, and from main when the page refuses; wait on the event only when one of the two
worked, then call Playwright's own close.
**Rejected**: leaving a crashed page's approval unsent — a session still at work then
leaves the teardown waiting on the question until it times out, only now and then. Always
sending it from main — it can overtake what the page sent just before. Always waiting for
the close event — a spec whose app is already gone sits out the full 15 s timeout in
teardown every run, and nothing turns red.
