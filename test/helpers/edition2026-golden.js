"use strict";

// protoc bodies (no length prefix) and the objects the decode node gives for them.
const GOLDEN = [
  {
    hex: "0a05616c70686110071a01611a016220022a080a02643112026e31",
    input: {
      name: "alpha",
      count: 7,
      tags: ["a", "b"],
      level: 2,
      detail: { id: "d1", note: "n1" },
    },
    object: {
      name: "alpha",
      count: 7,
      tags: ["a", "b"],
      level: "HIGH",
      detail: { id: "d1", note: "n1" },
    },
  },
  {
    hex: "0a0462657461100020012a040a026432",
    input: { name: "beta", count: 0, level: 1, detail: { id: "d2" } },
    object: { name: "beta", count: 0, level: "LOW", detail: { id: "d2" } },
  },
  {
    hex: "0a001a046f6e6c792a060a0264331200",
    input: { name: "", tags: ["only"], detail: { id: "d3", note: "" } },
    object: { name: "", tags: ["only"], detail: { id: "d3", note: "" } },
  },
];

module.exports = { GOLDEN };
