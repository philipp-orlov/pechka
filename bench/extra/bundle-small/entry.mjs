// A bundle of a few real packages, for pechka build and bun build (see bench/extra/README.md).
import Ajv from 'ajv';
import * as rx from 'rxjs';
import * as Immutable from 'immutable';
import { parseDocument } from 'htmlparser2';
import YAML from 'yaml';
import { format, addDays } from 'date-fns';

const ajv = new Ajv();
const valid = ajv.validate({ type: 'object', properties: { a: { type: 'number' } } }, { a: 1 });
const list = Immutable.List([1, 2, 3]).push(4);
let sum = 0;
rx.from([1, 2, 3]).pipe(rx.map((x) => x * 2)).subscribe((x) => { sum += x; });
const doc = parseDocument('<p>hi</p>');
console.log(valid, list.size, sum, doc.children.length, YAML.stringify({ a: 1 }).trim(), format(addDays(new Date(0), 1), 'yyyy'));
