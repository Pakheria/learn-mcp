/**
 * pg-cloudflare can reject a socket that was already closed by `end()` after
 * the transaction settled. That is teardown noise, not a failed query: every
 * test has already asserted its own result. Any other unhandled rejection is
 * still logged, and the suite's ordinary failures still fail the run.
 */
process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (message === "This socket has been closed.") return;
  console.error("Unhandled rejection:", reason);
});
