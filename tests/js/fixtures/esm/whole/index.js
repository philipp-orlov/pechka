const parse = (text) => 'parsed ' + text;
parse.camel = 1;
export default parse;
export { parse as 'module.exports' };
export const other = 2;
