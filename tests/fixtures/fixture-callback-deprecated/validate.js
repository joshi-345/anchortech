try {
  const { getRates } = require('./index.js');
  if (typeof getRates !== 'function') {
    console.error("Validation failed: getRates is not a function.");
    process.exit(1);
  }
  console.log("Validation passed successfully! No unresolved modules.");
  process.exit(0);
} catch (error) {
  console.error("Validation failed with error:");
  console.error(error.stack || error.message);
  process.exit(1);
}
