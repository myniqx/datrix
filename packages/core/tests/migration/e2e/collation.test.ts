/**
 * MySQL / MariaDB: the collation of new tables, the `collation` option, and
 * the conversion of tables created by versions up to 0.3.2.
 *
 * `collation: "utf8mb4_unicode_ci"` creates tables the way these versions did.
 */

import { afterEach, describe, expect, it } from "vitest";
import { defineConfig, diagnose, fixIssues } from "@datrix/core";
import type { Datrix, SchemaDefinition } from "@datrix/core";
import { MySQLAdapter } from "../../../../adapter-mysql/src/index";
import type { MySQLConfig } from "../../../../adapter-mysql/src/index";
import { getTestEnv } from "./setup/adapter";
import { getTmpDir } from "./setup/config";
import { applyMigration } from "./setup/helpers";
import { dropForeignKey } from "./setup/unchecked";

const adapterType = process.env["ADAPTER"]?.toLowerCase() ?? "json";
const isMariaDB = adapterType === "mariadb";
const isUuid = process.env["ID_TYPE"] === "uuid";

const OLD = "utf8mb4_unicode_ci";
const NEW = isMariaDB ? "utf8mb4_uca1400_nopad_as_cs" : "utf8mb4_0900_as_cs";
const TURKISH = isMariaDB
	? "utf8mb4_uca1400_turkish_nopad_as_cs"
	: "utf8mb4_tr_0900_as_cs";

const tag: SchemaDefinition = {
	name: "tag",
	fields: { name: { type: "string", maxLength: 40, unique: true } },
};
const author: SchemaDefinition = {
	name: "author",
	fields: {
		name: { type: "string", required: true },
		nick: { type: "string", maxLength: 40, default: "it's \\ me" },
		level: { type: "enum", values: ["low", "high"], default: "low" },
		data: { type: "json" },
		list: { type: "array", items: { type: "string" } },
		boss: { type: "relation", kind: "belongsTo", model: "author" },
	},
	indexes: [{ fields: ["name"] }, { fields: ["nick", "level"], unique: true }],
};
const post: SchemaDefinition = {
	name: "post",
	fields: {
		title: { type: "string" },
		author: {
			type: "relation",
			kind: "belongsTo",
			model: "author",
			onDelete: "cascade",
		},
		tags: { type: "relation", kind: "manyToMany", model: "tag" },
	},
};
const BASE = [tag, author, post];

describe.runIf(isMariaDB || adapterType === "mysql")("Collation", () => {
	const tmpDir = getTmpDir("collation");
	let datrix: Datrix;

	afterEach(async () => {
		await datrix?.shutdown();
	});

	async function open(
		schemas: SchemaDefinition[],
		options: Partial<MySQLConfig> = {},
		skipCreate = true,
	): Promise<void> {
		if (skipCreate) await datrix.shutdown();
		const { adapter, idType } = await getTestEnv(tmpDir, { skipCreate });
		const config = { ...(adapter.config as MySQLConfig), ...options };
		datrix = await defineConfig(() => ({
			adapter: new MySQLAdapter(config),
			idType,
			schemas,
			migration: { modelName: "_datrix_migration" },
		}))();
	}

	const migrate = async () => applyMigration(await datrix.beginMigrate());
	const sql = async (statement: string) =>
		(await datrix.getAdapter().executeRawQuery(statement, []))
			.rows as unknown as Record<string, string>[];

	/** Collations by `table.column`, and of the tables by name */
	async function collations(): Promise<Record<string, string>> {
		const columns = await sql(
			`SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) AS name, COLLATION_NAME AS value, DATA_TYPE AS type
			 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLLATION_NAME IS NOT NULL`,
		);
		const tables = await sql(
			`SELECT TABLE_NAME AS name, TABLE_COLLATION AS value FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`,
		);
		return Object.fromEntries(
			[...columns, ...tables]
				// JSON is text on MariaDB, always with this one
				.filter(({ value }) => value !== "utf8mb4_bin")
				.map(({ name, value }) => [name, value]),
		);
	}
	const used = async () => [...new Set(Object.values(await collations()))];

	/** The definition of a table without collations and implied defaults */
	const definition = async (table: string) =>
		(await sql(`SHOW CREATE TABLE \`${table}\``))[0]!
			["Create Table"]!.replace(/ (CHARACTER SET|DEFAULT CHARSET=)\s?\w+/g, "")
			.replace(/ COLLATE[ =]\w+/g, "")
			.split("\n")
			.map((line) => line.replace(/,$/, ""))
			// MariaDB calls the index of a new constraint like the constraint
			.map((line) => (isMariaDB ? line.replace(/^  KEY `\w+`/, "  KEY") : line))
			.sort();

	const textIssues = async () =>
		(await diagnose(datrix)).find(({ id }) => id === "text-comparison")!.issues;
	const allIssues = async () =>
		(await diagnose(datrix)).flatMap(({ issues }) => issues);

	const add = async (model: string, data: object) =>
		(await datrix.create(model, data as never)).id;
	const names = async (model: string, where: object, field = "name") =>
		(await datrix.findMany(model, { where: where as never }))
			.map((row) => row[field] as string)
			.sort();

	async function openOld(): Promise<void> {
		await open(BASE, { collation: OLD }, false);
		await migrate();
		expect(await used()).toEqual([OLD]);
		const tags = [
			await add("tag", { name: "Red" }),
			await add("tag", { name: "blue" }),
		];
		const boss = await add("author", {
			name: "Ann",
			nick: "a",
			data: { a: 1 },
			list: ["x"],
		});
		const worker = await add("author", { name: "ann", nick: "b", boss });
		await add("post", { title: "First", author: boss, tags });
		await add("post", { title: "first", author: worker, tags: [tags[0]] });
	}

	/** Reads through every link, and lets the database refuse a wrong one */
	async function checkRelations(): Promise<void> {
		expect(await names("post", { author: { name: "Ann" } }, "title")).toEqual([
			"First",
		]);
		expect(await names("post", { tags: { name: "blue" } }, "title")).toEqual([
			"First",
		]);
		expect(await names("author", { boss: { name: "Ann" } })).toEqual(["ann"]);
		const posts = await datrix.findMany("post", {
			where: { title: "First" } as never,
			populate: { author: true, tags: true } as never,
		});
		expect(posts).toMatchObject([{ author: { name: "Ann", nick: "a" } }]);
		expect(posts[0]!["tags"]).toHaveLength(2);
		await expect(
			sql(
				`UPDATE posts SET authorId = ${isUuid ? "'00000000-0000-7000-8000-000000000000'" : 999}`,
			),
		).rejects.toThrow(/foreign key/i);
	}

	it("creates tables that respect case and accents", async () => {
		await open(BASE, {}, false);
		await migrate();
		expect(await used()).toEqual([NEW]);
		expect(await allIssues()).toEqual([]);
	});

	describe("option", () => {
		const word: SchemaDefinition = {
			name: "word",
			fields: { name: { type: "string", maxLength: 40, unique: true } },
		};
		const sorted = async () =>
			(
				await datrix.findMany("word", { orderBy: { name: "asc" } as never })
			).map((row) => row["name"]);
		const fill = async () => {
			for (const name of ["z", "ş", "t", "s", "Ş", "S", "ı", "i", "h", "ç"]) {
				await add("word", { name });
			}
		};

		it("sorts by the rules of a language and compares exactly", async () => {
			await open([word], { collation: TURKISH }, false);
			await migrate();
			expect(await used()).toEqual([TURKISH]);
			await fill();
			expect((await sorted()).map((n) => (n as string).toLowerCase())).toEqual([
				"ç",
				"h",
				"ı",
				"i",
				"s",
				"s",
				"ş",
				"ş",
				"t",
				"z",
			]);
			expect(await names("word", { name: "ş" })).toEqual(["ş"]);
			expect(await names("word", { name: "Ş" })).toEqual(["Ş"]);
			expect(await names("word", { name: "s" })).toEqual(["s"]);
			expect(await names("word", { name: { $icontains: "Ş" } })).toEqual([
				"Ş",
				"ş",
			]);
			expect(await allIssues()).toEqual([]);
		});

		it("sorts a letter with an accent next to it by default", async () => {
			await open([word], {}, false);
			await migrate();
			await fill();
			const order = await sorted();
			expect(order.slice(-2)).toEqual(["t", "z"]);
			expect(order[0]).toBe("ç");
		});

		it("makes equality ignore case if asked for, but not patterns", async () => {
			const collation = isMariaDB
				? "utf8mb4_uca1400_as_ci"
				: "utf8mb4_0900_as_ci";
			await open([word], { collation }, false);
			await migrate();
			await add("word", { name: "Ann" });
			await expect(add("word", { name: "ann" })).rejects.toThrow();
			await add("word", { name: "Änn" });
			expect(await names("word", { name: "ANN" })).toEqual(["Ann"]);
			expect(await names("word", { name: { $contains: "ANN" } })).toEqual([]);
			expect(await names("word", { name: { $icontains: "ANN" } })).toEqual([
				"Ann",
			]);
			expect(await names("word", { name: { $regex: "^ann" } })).toEqual([]);
		});

		it.each([
			["utf8mb4_nonsense_as_cs", /does not know the collation/],
			["utf8mb4_bin; DROP TABLE x", /Invalid collation/],
			["latin1_bin", /Invalid collation/],
			["", /Invalid collation/],
		])("refuses %j when connecting", async (collation, message) => {
			await expect(open([word], { collation }, false)).rejects.toThrow(message);
		});
	});

	it("reports old tables, and migrate refers to them", async () => {
		await openOld();
		expect(await textIssues()).toEqual([]);

		await open(BASE);
		const session = await datrix.beginMigrate();
		expect(session.hasChanges()).toBe(false);
		const tables = (await session.findOutdatedText()).flatMap(
			(group) => group.tables,
		);
		expect(tables).toHaveLength(new Set(tables).size);
		expect(tables).toEqual(
			expect.arrayContaining(["_datrix", "authors", "posts", "tags"]),
		);

		const issues = await textIssues();
		const linked = issues.find(({ details }) =>
			details!.some((line) => line.includes("Linked by foreign keys")),
		);
		// Numbers have no collation, so only uuid ids tie tables together
		if (isUuid) {
			expect(linked?.details?.[0]).toMatch(/authors.*posts.*tags/);
		} else {
			expect(linked).toBeUndefined();
		}
	});

	it("converts old tables and keeps everything else", async () => {
		await openOld();
		// Definitions Datrix does not create itself
		await sql(
			`ALTER TABLE authors
			 MODIFY COLUMN name TEXT NOT NULL COMMENT 'it''s, a "name" COLLATE x',
			 ADD COLUMN extra VARCHAR(20) DEFAULT 'a, b' COMMENT 'c',
			 ADD COLUMN kind ENUM('a','b, c') DEFAULT 'a',
			 ADD COLUMN upper_name VARCHAR(60) GENERATED ALWAYS AS (UPPER(nick)) STORED,
			 ADD COLUMN code VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin DEFAULT 'q',
			 ADD COLUMN exact VARCHAR(9) COLLATE utf8mb4_bin`,
		);
		const before = {
			authors: await definition("authors"),
			posts: await definition("posts"),
			tags: await definition("tags"),
		};
		const rows = await sql("SELECT * FROM authors ORDER BY id");

		await open(BASE);
		expect(await names("author", { name: "ann" })).toEqual(["Ann", "ann"]);
		const outcomes = await fixIssues(await textIssues());
		expect(outcomes.every(({ status }) => status === "fixed")).toBe(true);

		expect(new Set(await used())).toEqual(new Set([NEW, "ascii_bin"]));
		expect(await definition("authors")).toEqual(before.authors);
		expect(await definition("posts")).toEqual(before.posts);
		expect(await definition("tags")).toEqual(before.tags);
		expect(
			await sql(
				`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
				 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'authors' AND COLLATION_NAME = 'utf8mb4_bin'
				 AND COLUMN_NAME IN ('exact', 'data', 'list') ORDER BY 1`,
			),
		).toEqual(
			(isMariaDB ? ["data", "exact", "list"] : ["exact"]).map((name) => ({
				name,
			})),
		);
		expect(await sql("SELECT * FROM authors ORDER BY id")).toEqual(rows);
		expect(await allIssues()).toEqual([]);
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);

		expect(await names("author", { name: "ann" })).toEqual(["ann"]);
		await add("tag", { name: "red" });
		await expect(add("tag", { name: "red" })).rejects.toThrow();
		await checkRelations();
	});

	it("leaves tables with another collation alone", async () => {
		await openOld();
		const lonely: SchemaDefinition = {
			name: "lonely",
			fields: { name: { type: "string" } },
		};
		await open([...BASE, lonely], { collation: OLD });
		await migrate();
		await sql(
			"ALTER TABLE lonelies CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci",
		);

		await sql(`CREATE TABLE host (name VARCHAR(20)) COLLATE = ${OLD}`);
		await open([...BASE, lonely]);
		await fixIssues(await textIssues());
		expect(await collations()).toMatchObject({
			host: OLD,
			"host.name": OLD,
			lonelies: "utf8mb4_general_ci",
			"lonelies.name": "utf8mb4_general_ci",
			authors: NEW,
		});
		expect(await textIssues()).toEqual([]);

		// A foreign key takes its column along, not the default of the table
		await sql(
			"ALTER TABLE posts DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci",
		);
		if (!isUuid) return;
		const adapter = datrix.getAdapter();
		await dropForeignKey(adapter, "posts", "authorId");
		await sql(
			`ALTER TABLE posts MODIFY COLUMN authorId CHAR(36) COLLATE ${OLD}`,
		);
		const outcomes = await fixIssues(await allIssues());
		expect(outcomes.map(({ status }) => status)).toEqual(["fixed", "fixed"]);
		expect(await collations()).toMatchObject({
			posts: "utf8mb4_general_ci",
			"posts.authorId": NEW,
		});
		expect(await allIssues()).toEqual([]);
	});

	const comment: SchemaDefinition = {
		name: "comment",
		fields: {
			text: { type: "string" },
			post: { type: "relation", kind: "belongsTo", model: "post" },
			likes: { type: "relation", kind: "manyToMany", model: "author" },
		},
	};
	const grown: SchemaDefinition[] = [
		{
			...tag,
			fields: {
				...tag.fields,
				label: { type: "string", maxLength: 20 },
				firstComment: { type: "relation", kind: "belongsTo", model: "comment" },
			},
		},
		author,
		post,
		comment,
	];

	it("migrates old tables together with new ones, and converts them later", async () => {
		await openOld();
		await open(grown);
		await migrate();
		expect((await datrix.beginMigrate()).hasChanges()).toBe(false);
		expect(await collations()).toMatchObject({
			comments: NEW,
			"comments.text": NEW,
			"tags.label": OLD,
			...(isUuid && {
				"comments.id": NEW,
				"comments.postId": OLD,
				"tags.firstCommentId": NEW,
			}),
		});

		const [first] = await datrix.findMany("post", {
			where: { title: { $like: "First" } } as never,
		});
		const [boss] = await datrix.findMany("author", {
			where: { nick: "a" } as never,
		});
		const id = await add("comment", {
			text: "Hi",
			post: first!.id,
			likes: [boss!.id],
		});
		await add("tag", { name: "green", firstComment: id });

		const check = async () => {
			expect(
				await names("comment", { post: { title: { $like: "First" } } }, "text"),
			).toEqual(["Hi"]);
			expect(await names("comment", { likes: { nick: "a" } }, "text")).toEqual([
				"Hi",
			]);
			expect(await names("tag", { firstComment: { text: "Hi" } })).toEqual([
				"green",
			]);
		};
		await check();

		// A changed column keeps the collation, a changed target brings its own
		const changed = grown.map((schema) =>
			schema.name === "comment"
				? {
						...schema,
						fields: {
							...schema.fields,
							post: {
								type: "relation",
								kind: "belongsTo",
								model: "post",
								onDelete: "cascade",
							} as const,
						},
					}
				: schema,
		);
		await open(changed);
		await migrate();
		if (isUuid) expect((await collations())["comments.postId"]).toBe(OLD);

		const outcomes = await fixIssues(await textIssues());
		expect(outcomes.filter(({ status }) => status !== "fixed")).toEqual([]);
		expect(await used()).toEqual([NEW]);
		expect(await allIssues()).toEqual([]);
		await check();
		await checkRelations();
	});

	it("points an old relation at a new table", async () => {
		await openOld();
		await datrix.deleteMany("post", {} as never);
		const writer: SchemaDefinition = {
			name: "writer",
			fields: { name: { type: "string" } },
		};
		const moved: SchemaDefinition = {
			...post,
			fields: {
				...post.fields,
				author: { type: "relation", kind: "belongsTo", model: "writer" },
			},
		};
		await open([tag, author, writer, moved]);
		await migrate();
		const id = await add("writer", { name: "New" });
		await add("post", { title: "x", author: id });
		expect(await names("post", { author: { name: "New" } }, "title")).toEqual([
			"x",
		]);
		await fixIssues(await textIssues());
		expect(await used()).toEqual([NEW]);
		expect(await allIssues()).toEqual([]);
	});

	it.runIf(isUuid)("continues an interrupted conversion", async () => {
		await openOld();
		await open(BASE);
		// The constraints are gone, and one table is done
		const adapter = datrix.getAdapter();
		for (const { name } of await sql(
			"SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()",
		)) {
			for (const fk of await adapter.inspector!.foreignKeys!.list(name!)) {
				await dropForeignKey(adapter, name!, fk.column);
			}
		}
		await sql(
			`ALTER TABLE authors CONVERT TO CHARACTER SET utf8mb4 COLLATE ${NEW}`,
		);

		const issues = await allIssues();
		expect(new Set(issues.map(({ check }) => check))).toEqual(
			new Set(["text-comparison", "foreign-keys"]),
		);
		const outcomes = await fixIssues(issues);
		expect(outcomes.filter(({ status }) => status !== "fixed")).toEqual([]);
		expect(await used()).toEqual([NEW]);
		expect(await allIssues()).toEqual([]);
		await checkRelations();
	});

	it("changes nothing when values would become equal", async () => {
		await openOld();
		// A soft hyphen counts only in the old collation
		await sql("UPDATE tags SET name = 'bl\u00adue' WHERE name = 'Red'");
		await sql("UPDATE tags SET name = 'blue' WHERE name = 'blue'");
		await open(BASE);
		const issue = (await textIssues()).find(
			({ table, details }) =>
				table === "tags" || details!.some((line) => line.includes("tags")),
		)!;
		const before = await collations();
		expect(await fixIssues([issue])).toMatchObject([
			{ status: "failed", reason: /unique name would be equal/ },
		]);
		expect(await collations()).toEqual(before);
		expect(
			await datrix.getAdapter().inspector!.foreignKeys!.list("posts"),
		).toHaveLength(1);
	});

	it.runIf(isUuid)("does not touch keys that other tables use", async () => {
		await openOld();
		await sql(
			`CREATE TABLE host (authorId CHAR(36), FOREIGN KEY (authorId) REFERENCES authors(id)) COLLATE = ${OLD}`,
		);
		await open(BASE);
		const issue = (await textIssues()).find(({ details }) =>
			details!.some((line) => line.includes("does not manage host")),
		);
		expect(issue).toBeDefined();
		expect(issue!.fix).toBeUndefined();
		await sql("DROP TABLE host");
	});

	it("finds duplicates the way the new index will", async () => {
		const plain: SchemaDefinition = {
			name: "item",
			fields: { name: { type: "string", maxLength: 40 } },
		};
		const unique: SchemaDefinition = {
			name: "item",
			fields: { name: { type: "string", maxLength: 40, unique: true } },
		};
		await open([plain], { collation: OLD }, false);
		await migrate();
		await add("item", { name: "Ann" });
		await add("item", { name: "ann" });

		await open([unique]);
		expect(
			await (await datrix.beginMigrate()).findDataConflicts(),
		).toHaveLength(1);
		await open([plain]);
		await fixIssues(await textIssues());
		await open([unique]);
		expect(await (await datrix.beginMigrate()).findDataConflicts()).toEqual([]);
		await migrate();
		await expect(add("item", { name: "ann" })).rejects.toThrow();
		await add("item", { name: "ANN" });
	});
});
