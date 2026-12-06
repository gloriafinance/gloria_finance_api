// The tests run on `bun test`, but the suite is written with the Jest API
// (`describe`, `it`, `expect`, `jest.fn`, ...), which Bun implements at
// runtime. This reference gives the editor and `tsc` those globals.
/// <reference types="jest" />
