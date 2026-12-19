import type { ExprNode, LiteralNode, SqlConditionNode, SqlQueryNode, WriteNode } from "./sql.js";

/** An object name, optionally qualified by its schema: [[schema.name]]. */
export interface SchemaName {
  readonly name: string;
  readonly schema?: string;
}

/** ON CONFLICT of a PRIMARY KEY, NOT NULL or UNIQUE constraint. */
export type ConflictAction = "rollback" | "abort" | "fail" | "ignore" | "replace";

/** ON DELETE / ON UPDATE of a foreign key. */
export type ForeignKeyAction = "setNull" | "setDefault" | "cascade" | "restrict" | "noAction";

/** DEFERRABLE INITIALLY DEFERRED | IMMEDIATE, plain DEFERRABLE, or NOT DEFERRABLE. */
export type Deferrable = "initiallyDeferred" | "initiallyImmediate" | "deferrable" | "notDeferrable";

/** The collations the runtime reports in pragma_collation_list. */
export type DdlCollation = "BINARY" | "NOCASE" | "RTRIM";

export interface ForeignKeyNode {
  readonly table: string;
  readonly columns?: readonly string[];
  readonly onDelete?: ForeignKeyAction;
  readonly onUpdate?: ForeignKeyAction;
  readonly match?: string;
  readonly deferrable?: Deferrable;
}

/** One column constraint; name renders CONSTRAINT [[name]] before it. */
export type ColumnConstraintNode = { readonly name?: string } & (
  | { readonly kind: "primaryKey"; readonly order?: "asc" | "desc"; readonly conflict?: ConflictAction; readonly autoincrement?: true }
  | { readonly kind: "notNull"; readonly conflict?: ConflictAction }
  | { readonly kind: "null" }
  | { readonly kind: "unique"; readonly conflict?: ConflictAction }
  | { readonly kind: "check"; readonly condition: SqlConditionNode }
  /** DEFAULT literal, or DEFAULT (expr) for an expression over no column. */
  | { readonly kind: "default"; readonly value: LiteralNode | ExprNode }
  /** GENERATED ALWAYS AS (expr) VIRTUAL | STORED over the table's columns. */
  | { readonly kind: "generated"; readonly expr: ExprNode; readonly stored?: true }
  | { readonly kind: "collate"; readonly collation: DdlCollation }
  | { readonly kind: "references"; readonly foreignKey: ForeignKeyNode }
);

export interface ColumnDefNode {
  readonly name: string;
  /** The declared type name, which decides the column affinity (and the allowed values of a STRICT table). */
  readonly type?: string;
  readonly constraints: readonly ColumnConstraintNode[];
}

/** One table constraint; name renders CONSTRAINT [[name]] before it. */
export type TableConstraintNode = { readonly name?: string } & (
  | { readonly kind: "primaryKey"; readonly columns: readonly string[]; readonly conflict?: ConflictAction; readonly autoincrement?: true }
  | { readonly kind: "unique"; readonly columns: readonly string[]; readonly conflict?: ConflictAction }
  | { readonly kind: "check"; readonly condition: SqlConditionNode }
  | { readonly kind: "foreignKey"; readonly columns: readonly string[]; readonly foreignKey: ForeignKeyNode }
);

export interface CreateTableNode {
  readonly kind: "createTable";
  readonly name: SchemaName;
  readonly temp?: true;
  readonly ifNotExists?: true;
  readonly columns: readonly ColumnDefNode[];
  readonly constraints: readonly TableConstraintNode[];
  readonly strict?: true;
  readonly withoutRowid?: true;
  /** CREATE TABLE ... AS SELECT: the query instead of columns. */
  readonly as?: SqlQueryNode;
}

export type AlterActionNode =
  | { readonly kind: "renameTo"; readonly to: string }
  | { readonly kind: "renameColumn"; readonly from: string; readonly to: string }
  | { readonly kind: "addColumn"; readonly column: ColumnDefNode }
  | { readonly kind: "dropColumn"; readonly column: string }
  /** ADD [CONSTRAINT name] CHECK (condition). */
  | { readonly kind: "addCheck"; readonly condition: SqlConditionNode; readonly name?: string }
  | { readonly kind: "dropConstraint"; readonly name: string }
  | { readonly kind: "setNotNull"; readonly column: string }
  | { readonly kind: "dropNotNull"; readonly column: string };

export interface AlterTableNode {
  readonly kind: "alterTable";
  readonly name: SchemaName;
  readonly action: AlterActionNode;
}

/** An indexed column: a column name or an expression over the table's columns. */
export type IndexedColumnNode = ({ readonly column: string } | { readonly expr: ExprNode }) & {
  readonly collate?: DdlCollation;
  readonly order?: "asc" | "desc";
};

export interface CreateIndexNode {
  readonly kind: "createIndex";
  readonly name: SchemaName;
  readonly unique?: true;
  readonly ifNotExists?: true;
  /** The indexed table, in the index's schema. */
  readonly table: string;
  readonly columns: readonly IndexedColumnNode[];
  /** A partial index: WHERE condition over the table. */
  readonly where?: SqlConditionNode;
}

export interface CreateViewNode {
  readonly kind: "createView";
  readonly name: SchemaName;
  readonly temp?: true;
  readonly ifNotExists?: true;
  readonly columns?: readonly string[];
  readonly query: SqlQueryNode;
}

export type RaiseAction = "ignore" | "rollback" | "abort" | "fail";

/** raise(): SELECT RAISE(action[, message]) [WHERE condition], a trigger body statement only. */
export interface RaiseNode {
  readonly kind: "raise";
  readonly action: RaiseAction;
  /** A literal text, or a text expression over the trigger's new/old rows rendered unbound with its qualifiers. */
  readonly message?: string | ExprNode;
  readonly when?: SqlConditionNode;
}

/** A trigger body statement: INSERT, UPDATE, DELETE, SELECT or raise(). */
export type TriggerStatementNode = WriteNode | SqlQueryNode | RaiseNode;

export type TriggerTiming = "before" | "after" | "insteadOf";
export type TriggerEvent = "insert" | "update" | "delete";

export interface CreateTriggerNode {
  readonly kind: "createTrigger";
  readonly name: SchemaName;
  readonly temp?: true;
  readonly ifNotExists?: true;
  readonly timing: TriggerTiming;
  readonly event: TriggerEvent;
  /** UPDATE OF columns. */
  readonly of?: readonly string[];
  /** The table or view the trigger is on, in the trigger's schema. */
  readonly table: string;
  readonly forEachRow?: true;
  readonly when?: SqlConditionNode;
  readonly body: readonly TriggerStatementNode[];
}

/**
 * A module argument: a column declaration, [+]name [type], where + marks an R*Tree auxiliary column and type is a type
 * name (or FTS5's UNINDEXED), or a name = 'literal' option.
 */
export type ModuleArgNode =
  | { readonly column: string; readonly type?: string; readonly auxiliary?: true }
  | { readonly option: string; readonly value: LiteralNode };

export interface CreateVirtualTableNode {
  readonly kind: "createVirtualTable";
  readonly name: SchemaName;
  readonly ifNotExists?: true;
  readonly module: string;
  readonly args: readonly ModuleArgNode[];
}

export type DropObject = "table" | "index" | "view" | "trigger";

export interface DropNode {
  readonly kind: "drop";
  readonly object: DropObject;
  readonly name: SchemaName;
  readonly ifExists?: true;
}

export type DdlNode = CreateTableNode | AlterTableNode | CreateIndexNode | CreateViewNode | CreateTriggerNode | CreateVirtualTableNode | DropNode;

/** A result column of a statement that returns rows: its engine name and how the adapter scans it. */
export interface ResultColumnNode {
  readonly name: string;
  readonly type: "TEXT" | "INTEGER" | "NUMERIC";
  readonly nullable?: true;
}

/** A PRAGMA argument or value: a validated identifier ([[name]]), a bare keyword (NORMAL, ON, PASSIVE) or a literal. */
export type PragmaValueNode = { readonly kind: "identifier"; readonly name: string } | { readonly kind: "keyword"; readonly name: string } | LiteralNode;

/** A statement EXPLAIN runs over: a query, a write, a DDL or another administrative statement. */
export type ExplainedNode = SqlQueryNode | WriteNode | DdlNode | Exclude<AdminNode, { readonly kind: "explain" }> | TransactionControlNode;

export type AdminNode =
  | { readonly kind: "attach"; readonly file: LiteralNode; readonly schema: string }
  | { readonly kind: "detach"; readonly schema: string }
  | { readonly kind: "vacuum"; readonly schema?: string; readonly into?: LiteralNode }
  /** ANALYZE [schema | table | index | schema.table]. */
  | { readonly kind: "analyze"; readonly target?: SchemaName }
  /** REINDEX [collation | table | index | schema.table]. */
  | { readonly kind: "reindex"; readonly target?: SchemaName }
  | { readonly kind: "explain"; readonly queryPlan?: true; readonly statement: ExplainedNode; readonly columns: readonly ResultColumnNode[] }
  /** PRAGMA [schema.]name [(arg) | = value]; a read (no value) has the columns of its rows. */
  | {
      readonly kind: "pragma";
      readonly name: string;
      readonly schema?: string;
      readonly arg?: PragmaValueNode;
      readonly value?: PragmaValueNode;
      readonly columns?: readonly ResultColumnNode[];
    };

export type TransactionMode = "deferred" | "immediate" | "exclusive";

export type TransactionControlNode =
  | { readonly kind: "begin"; readonly mode?: TransactionMode }
  | { readonly kind: "commit" }
  | { readonly kind: "end" }
  | { readonly kind: "rollback" }
  | { readonly kind: "savepoint"; readonly name: string }
  | { readonly kind: "release"; readonly name: string }
  | { readonly kind: "rollbackTo"; readonly name: string };

/** A schema statement with its execution opt-in: allowSchemaChange() for DDL, allowAdmin() for administrative and transaction-control statements. */
export interface SchemaStatementNode {
  readonly statement: DdlNode | AdminNode | TransactionControlNode;
  readonly allowSchemaChange?: true;
  readonly allowAdmin?: true;
}

/** The names a statement creates, changes or drops, and the tables it is on: what the execution guard checks. */
export function schemaTargets(node: SchemaStatementNode["statement"]): string[] {
  switch (node.kind) {
    case "createTable":
    case "createView":
    case "createVirtualTable":
    case "drop":
      return [node.name.name];
    case "alterTable":
      return node.action.kind === "renameTo" ? [node.name.name, node.action.to] : [node.name.name];
    case "createIndex":
    case "createTrigger":
      return [node.name.name, node.table];
    case "analyze":
    case "reindex":
      return node.target === undefined ? [] : [node.target.name];
    default:
      return [];
  }
}
