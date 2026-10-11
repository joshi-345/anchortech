// Entry point — imports two buggy modules
const { processA } = require('./moduleA');
const { processB } = require('./moduleB');

console.log(processA('test'));
console.log(processB(42));
