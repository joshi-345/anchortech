// This file has an intentional bug — SyntaxError
function parseData(input) {
  // Missing closing paren on purpose
  return input.split(','.map(x => x.trim());
}

module.exports = { parseData };
