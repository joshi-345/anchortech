// Bug: undefined reference
function processB(num) {
  return undeclaredVariable + num;
}

module.exports = { processB };
