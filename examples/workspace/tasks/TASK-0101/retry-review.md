---
outbound: pr-comment
step: TASK-0101 W2.2
target: https://github.com/acme/atlas/pull/412
status: draft
send: manual
---

# Duplicate invite on retry

<!-- send:start -->
When the mailer times out after accepting a message, the retry sends a second invitation. Could we reuse the invitation ID as the idempotency key and cover the timeout in a test?
<!-- send:end -->
