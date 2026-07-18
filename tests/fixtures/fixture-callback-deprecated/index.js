// Deprecated callback pattern using the request library
const request = require('request');

function getRates(url, cb) {
  console.log("Requesting rates from:", url);
  request(url, function(error, response, body) {
    if (error) {
      cb(error);
    } else {
      try {
        const parsed = JSON.parse(body);
        cb(null, parsed);
      } catch (err) {
        cb(err);
      }
    }
  });
}

module.exports = { getRates };
