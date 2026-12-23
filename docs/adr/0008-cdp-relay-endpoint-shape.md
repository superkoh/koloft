# 0008 The CDP relay: a secret path per tab, a fresh port, no discovery

**Constraint**: any local process can connect to a loopback port, but only a session's
own agent may reach that session's browser tabs. Any fixed port number may already be
taken by another program when Koloft starts.
**Decision**: one WebSocket server on 127.0.0.1, on a port the OS picks fresh each run.
Each tab gets its own secret 32-hex path. An agent that already knows its address keeps
it when Koloft restarts, so for a tab on this Mac the address lives as long as the tab: the
terminal host holds the port and leads it to the relay of the Koloft that is there
(ADR-0062), and the path is made from the tab's pass, which both Kolofts know (ADR-0052). For
a tab on another machine both are new each run. No listing endpoint, no `/json`
discovery, one client per endpoint, and the Settings switch is the only control.
**Rejected**: Chrome's standard `/json/list` and `/json/version`, which hand every
tab's path to any process that asks. A fixed or remembered port, which can be taken.
A confirmation prompt for each session, which puts a person in every agent loop.
