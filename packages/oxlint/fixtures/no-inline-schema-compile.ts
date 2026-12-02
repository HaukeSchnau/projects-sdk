import * as Schema from "effect/Schema";

const Homework = Schema.Struct({ title: Schema.String });
const decodeHomework = Schema.decodeUnknownSync(Homework);

const tables = { homework: { codec: Homework } };
const registry = new Map([["homework", { schema: Homework }]]);

// oxlint-disable-next-line schnau/no-inline-schema-compile -- fixture: compiled on every call
export const parse = (input: string) => Schema.decodeUnknownSync(Homework)(input);

export const parseInline = (input: string) =>
  // oxlint-disable-next-line schnau/no-inline-schema-compile -- fixture: schema and compiler on every call
  Schema.decodeUnknownSync(Schema.Struct({ title: Schema.String }))(input);

export const parseLocal = (input: string) => {
  const Local = Schema.Struct({ title: Schema.String });

  // oxlint-disable-next-line schnau/no-inline-schema-compile -- fixture: a local schema built from module-level values
  return Schema.decodeUnknownSync(Local)(input);
};

export const parseTitled = (title: string, input: string) =>
  // oxlint-disable-next-line schnau/no-inline-schema-compile -- fixture: a field named like a parameter reads no parameter
  Schema.decodeUnknownSync(Schema.Struct({ title: Schema.String }))(`${input}${title}`);

// Hoisted compilers pass, and so do schemas built from a value bound inside the function, which a
// module-level const can't hold.
export const parseHoisted = (input: string) => decodeHomework(input);

export const parseWith = (codec: typeof Homework, input: string) =>
  Schema.decodeUnknownSync(codec)(input);

export const parseRow = (table: typeof tables.homework, input: string) =>
  Schema.decodeUnknownSync(table.codec)(input);

export const matches = (fields: typeof Homework.fields, input: string) =>
  Schema.is(Schema.Struct(fields))(input);

export const parseList = (item: typeof Homework, input: string) => {
  const List = Schema.Array(item);

  return Schema.decodeUnknownSync(List)(input);
};

export const encodeRegistered = (value: string) => {
  const encoded = [];

  for (const entry of registry.values())
    encoded.push(Schema.encodeUnknownSync(entry.schema)(value));

  return encoded;
};

export const decodeRegistered = (input: string) => {
  const entry = registry.get("homework");

  return entry === undefined ? input : Schema.decodeUnknownSync(entry.schema)(input);
};
