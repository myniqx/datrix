import { resolve } from "node:path";
import type { DatabaseAdapter } from "@datrix/core";
import { describe, expect, it } from "vitest";
import { MongoDBAdapter } from "../../adapter-mongodb/src/index";
import { MySQLAdapter } from "../../adapter-mysql/src/index";
import { createPostgresAdapter } from "../../adapter-postgres/src/index";
import { JsonAdapter } from "../../adapter-json/src/index";
import { serializeError } from "../src/errors";
import { getPanelInfo, getSecrets, parseConnectionTarget } from "../src/info";

const PASSWORD = "s3cret-p@ss";
const ESCAPED = encodeURIComponent(PASSWORD);
const asAdapter = (adapter: unknown) => adapter as DatabaseAdapter;

/** None of the constructors opens a connection */
const adapters = {
	json: asAdapter(new JsonAdapter({ root: "./data" })),
	mongodb: asAdapter(
		new MongoDBAdapter({
			uri: `mongodb://admin:${ESCAPED}@db1:27017,db2:27018/?replicaSet=rs`,
			database: "shop",
		}),
	),
	mysql: asAdapter(
		new MySQLAdapter({
			host: "db.local",
			port: 3307,
			database: "shop",
			user: "admin",
			password: PASSWORD,
		}),
	),
	mysqlUrl: asAdapter(
		new MySQLAdapter({
			connectionString: `mysql://admin:${ESCAPED}@db.local:3307/shop`,
			database: "",
			user: "",
			password: "",
		}),
	),
	postgres: asAdapter(
		createPostgresAdapter({
			host: "db.local",
			port: 5433,
			database: "shop",
			user: "admin",
			password: PASSWORD,
			min: 0,
		}),
	),
};

describe("getPanelInfo", () => {
	it.each([
		["json", { adapter: "json", host: null, database: resolve("data") }],
		[
			"mongodb",
			{ adapter: "mongodb", host: "db1:27017,db2:27018", database: "shop" },
		],
		["mysql", { adapter: "mysql", host: "db.local:3307", database: "shop" }],
		["mysqlUrl", { adapter: "mysql", host: "db.local:3307", database: "shop" }],
		[
			"postgres",
			{ adapter: "postgres", host: "db.local:5433", database: "shop" },
		],
	] as const)("describes %s without credentials", (name, expected) => {
		expect(getPanelInfo(adapters[name])).toEqual(expected);
	});

	it("does not fail on a postgres driver without a target", () => {
		const adapter = asAdapter({ name: "postgres", config: { runner: {} } });
		expect(getPanelInfo(adapter)).toEqual({
			adapter: "postgres",
			host: null,
			database: null,
		});
	});
});

describe("parseConnectionTarget", () => {
	it.each([
		["mongodb://localhost", "localhost", null],
		["mongodb+srv://u:p@c.example.net/app?w=1", "c.example.net", "app"],
		["postgres://u:p@ss@h:1/my%20db", "h:1", "my db"],
		["not a uri", null, null],
	])("reads %s", (uri, host, database) => {
		expect(parseConnectionTarget(uri)).toEqual({ host, database });
	});

	it.each(["u:se/cret@h/db", "u:se?cret@h/db", "u:s@e#cret@h/db"])(
		"returns nothing when the password is not escaped: %s",
		(rest) => {
			expect(parseConnectionTarget(`mysql://${rest}`)).toEqual({
				host: null,
				database: null,
			});
		},
	);
});

describe("serializeError", () => {
	it.each(["mongodb", "mysql", "mysqlUrl"] as const)(
		"removes the credentials of %s",
		(name) => {
			const adapter = adapters[name];
			const config = adapter.config as Record<string, unknown>;
			const uri = config["uri"] ?? config["connectionString"] ?? PASSWORD;
			const error = Object.assign(new Error(`cannot connect to ${uri}`), {
				code: "X",
				toJSON: () => ({
					type: "E",
					message: `cannot connect to ${uri}`,
					code: "X",
					context: { list: [`password ${PASSWORD}`], params: ["hash"] },
					cause: { message: `mysql://a:${ESCAPED}@h/db`, name: "Error" },
				}),
			});
			const text = JSON.stringify(serializeError(error, getSecrets(adapter)));
			expect(text).not.toContain(PASSWORD);
			expect(text).not.toContain(ESCAPED);
			expect(text).not.toContain("hash");
			expect(text).toContain("cannot connect to");
		},
	);

	it("sends other errors without a stack", () => {
		expect(serializeError(new TypeError("no"), [])).toEqual({
			type: "TypeError",
			message: "no",
			code: "UNKNOWN_ERROR",
		});
	});

	it("does not garble messages with a trivial password", () => {
		const adapter = asAdapter({
			name: "mysql",
			config: { user: "postgres", password: "postgres" },
		});
		expect(getSecrets(adapter)).toEqual([]);
	});
});
