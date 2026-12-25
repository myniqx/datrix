import { describe } from "vitest";
import { testRelationWrites } from "./relation-write-matrix";

describe("Relation writes", () => {
	testRelationWrites("manyToMany");
});
