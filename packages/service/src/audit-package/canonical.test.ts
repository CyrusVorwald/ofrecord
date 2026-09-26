import { describe, expect, it } from "vitest";
import { sha256Hex } from "../hash.ts";
import { canonicalJson, utf8 } from "./canonical.ts";

describe("canonicalJson", () => {
  it("sorts keys by code unit at every depth, indents two spaces, and ends with a newline", () => {
    const value = { b: 1, a: { d: [3, { z: true, y: null }], c: "x" }, "10": 0, "9": 0, B: 2 };
    expect(canonicalJson(value)).toBe(
      [
        "{",
        '  "10": 0,',
        '  "9": 0,',
        '  "B": 2,',
        '  "a": {',
        '    "c": "x",',
        '    "d": [',
        "      3,",
        "      {",
        '        "y": null,',
        '        "z": true',
        "      }",
        "    ]",
        "  },",
        '  "b": 1',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("gives the same text whatever the insertion order", () => {
    expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(
      canonicalJson({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });

  it("orders keys by UTF-16 code unit, not by locale", () => {
    const text = canonicalJson({ é: 1, z: 2, Z: 3, "\u{1F600}": 4, "\uFF21": 5 });
    expect(Object.keys(JSON.parse(text))).toEqual(["Z", "z", "é", "\u{1F600}", "\uFF21"]);
  });

  it("writes empty containers, escapes strings, and keeps numbers as JSON writes them", () => {
    expect(canonicalJson({ a: [], b: {}, c: 'q"\n\u2028', d: -0, e: 1.5e-7, f: 1e21 })).toBe(
      '{\n  "a": [],\n  "b": {},\n  "c": "q\\"\\n\u2028",\n  "d": 0,\n  "e": 1.5e-7,\n  "f": 1e+21\n}\n',
    );
    expect(canonicalJson("x")).toBe('"x"\n');
    expect(canonicalJson(null)).toBe("null\n");
  });

  it("round trips through JSON.parse", () => {
    const value = {
      list: [
        { id: "a", n: 1 },
        { id: "b", n: null },
      ],
      ok: false,
      name: "Ana Ruiz",
    };
    expect(JSON.parse(canonicalJson(value))).toEqual(value);
  });

  it("accepts objects without a prototype", () => {
    const bare = Object.assign(Object.create(null), { b: 1, a: 2 });
    expect(canonicalJson(bare)).toBe('{\n  "a": 2,\n  "b": 1\n}\n');
  });

  it("refuses values JSON would drop or coerce, naming the path", () => {
    expect(() => canonicalJson({ a: undefined })).toThrow("$.a is undefined");
    expect(() => canonicalJson({ a: [1, Number.NaN] })).toThrow("$.a[1] is NaN");
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow("Infinity");
    expect(() => canonicalJson({ at: new Date(0) })).toThrow("$.at is a Date");
    expect(() => canonicalJson(new Map())).toThrow("Map");
    expect(() => canonicalJson({ n: 1n })).toThrow("bigint");
    expect(() => canonicalJson({ f: () => 1 })).toThrow("function");
    expect(() => canonicalJson({ s: Symbol("x") })).toThrow("symbol");
    // biome-ignore lint/suspicious/noSparseArray: a hole is the case under test
    expect(() => canonicalJson([1, , 3])).toThrow("$[1] is missing");
    class Row {
      id = "a";
    }
    expect(() => canonicalJson({ row: new Row() })).toThrow("$.row is a Row");
  });
});

describe("sha256Hex", () => {
  it("hashes bytes and the UTF-8 of a string the same way", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex(utf8("café"))).toBe(sha256Hex("café"));
    expect(utf8("é")).toEqual(new Uint8Array([0xc3, 0xa9]));
  });
});
