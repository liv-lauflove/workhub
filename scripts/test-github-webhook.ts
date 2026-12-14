import('./test-github-webhook-security.mjs').catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
