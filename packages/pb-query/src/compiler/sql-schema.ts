import { PbQueryError } from "../ast/errors.js";
import type {
  AdminNode,
  ColumnConstraintNode,
  ColumnDefNode,
  ConflictAction,
  DdlNode,
  Deferrable,
  ForeignKeyAction,
  ForeignKeyNode,
  PragmaValueNode,
  SchemaName,
  SchemaStatementNode,
  TableConstraintNode,
  TransactionControlNode,
  TriggerStatementNode,
} from "../ast/sql-schema.js";
import { querySlots, type ExprNode, type SqlConditionNode, type SqlQueryNode, type StatementKind, type WriteNode } from "../ast/sql.js";
import { createSchemaStart } from "../dsl/sql-schema.js";
import type { CompiledSql } from "../dsl/sql.js";
import { compileCondition, compileDdlExpression, compileExpression, compileQuery, compileWrite, serializeLiteral } from "./sql.js";

const CONFLICT: Record<ConflictAction, string> = { rollback: "ROLLBACK", abort: "ABORT", fail: "FAIL", ignore: "IGNORE", replace: "REPLACE" };
const FK_ACTION: Record<ForeignKeyAction, string> = {
  setNull: "SET NULL",
  setDefault: "SET DEFAULT",
  cascade: "CASCADE",
  restrict: "RESTRICT",
  noAction: "NO ACTION",
};
const DEFERRABLE: Record<Deferrable, string> = {
  initiallyDeferred: "DEFERRABLE INITIALLY DEFERRED",
  initiallyImmediate: "DEFERRABLE INITIALLY IMMEDIATE",
  deferrable: "DEFERRABLE",
  notDeferrable: "NOT DEFERRABLE",
};
const TIMING = { before: "BEFORE", after: "AFTER", insteadOf: "INSTEAD OF" } as const;

const unbound = (params: Record<string, unknown>, where: string): void => {
  if (Object.keys(params).length > 0) throw new PbQueryError(`${where} cannot bind values: SQLite stores it as text, so write values with literal()`);
};

/** A condition SQLite stores in the schema: rendered without parameters. */
function conditionSql(node: SqlConditionNode, where: string): string {
  const { sql, params } = compileCondition(node);
  unbound(params, where);
  return sql;
}

/** A query of a view, trigger or CTAS; a BLOB column would be stored as its hex() text, so it is refused. */
function querySql(node: SqlQueryNode, where: string, bound: boolean): CompiledSql {
  if (node === undefined) throw new PbQueryError(`${where} takes a select() or values() query`);
  const { sql, params } = compileQuery(node);
  if (!bound) unbound(params, where);
  const blob = querySlots(node).find(([, slot]) => slot.blob === true);
  if (blob !== undefined) throw new PbQueryError(`${where} cannot return the BLOB column ${blob[0]}: it would be read through hex()`);
  return { sql, params };
}

function writeSql(node: WriteNode): string {
  const { sql, params } = compileWrite(node);
  unbound(params, "A trigger body statement");
  return sql;
}

const quoted = (names: readonly string[]) => names.map((name) => `[[${name}]]`).join(", ");
const objectName = (name: SchemaName) => (name.schema === undefined ? `[[${name.name}]]` : `[[${name.schema}.${name.name}]]`);
const conflictSql = (conflict: ConflictAction | undefined) => (conflict === undefined ? "" : ` ON CONFLICT ${CONFLICT[conflict]}`);
const constraintName = (name: string | undefined) => (name === undefined ? "" : `CONSTRAINT [[${name}]] `);

function foreignKeySql(fk: ForeignKeyNode): string {
  let sql = `REFERENCES [[${fk.table}]]`;
  if (fk.columns !== undefined) sql += ` (${quoted(fk.columns)})`;
  if (fk.onDelete !== undefined) sql += ` ON DELETE ${FK_ACTION[fk.onDelete]}`;
  if (fk.onUpdate !== undefined) sql += ` ON UPDATE ${FK_ACTION[fk.onUpdate]}`;
  if (fk.match !== undefined) sql += ` MATCH [[${fk.match}]]`;
  if (fk.deferrable !== undefined) sql += ` ${DEFERRABLE[fk.deferrable]}`;
  return sql;
}

function columnConstraintSql(constraint: ColumnConstraintNode): string {
  const prefix = constraintName(constraint.name);
  switch (constraint.kind) {
    case "primaryKey":
      return `${prefix}PRIMARY KEY${constraint.order === undefined ? "" : ` ${constraint.order.toUpperCase()}`}${conflictSql(constraint.conflict)}${constraint.autoincrement === true ? " AUTOINCREMENT" : ""}`;
    case "notNull":
      return `${prefix}NOT NULL${conflictSql(constraint.conflict)}`;
    case "null":
      return `${prefix}NULL`;
    case "unique":
      return `${prefix}UNIQUE${conflictSql(constraint.conflict)}`;
    case "check":
      return `${prefix}CHECK (${conditionSql(constraint.condition, "CHECK")})`;
    case "default":
      return `${prefix}DEFAULT ${constraint.value.kind === "literal" ? serializeLiteral(constraint.value) : `(${compileDdlExpression(constraint.value)})`}`;
    case "generated":
      return `${prefix}GENERATED ALWAYS AS (${compileDdlExpression(constraint.expr)}) ${constraint.stored === true ? "STORED" : "VIRTUAL"}`;
    case "collate":
      return `${prefix}COLLATE ${constraint.collation}`;
    case "references":
      return `${prefix}${foreignKeySql(constraint.foreignKey)}`;
  }
}

function columnSql(column: ColumnDefNode): string {
  return [`[[${column.name}]]`, ...(column.type === undefined ? [] : [column.type]), ...column.constraints.map(columnConstraintSql)].join(" ");
}

function tableConstraintSql(constraint: TableConstraintNode): string {
  const prefix = constraintName(constraint.name);
  switch (constraint.kind) {
    case "primaryKey":
      return `${prefix}PRIMARY KEY (${quoted(constraint.columns)}${constraint.autoincrement === true ? " AUTOINCREMENT" : ""})${conflictSql(constraint.conflict)}`;
    case "unique":
      return `${prefix}UNIQUE (${quoted(constraint.columns)})${conflictSql(constraint.conflict)}`;
    case "check":
      return `${prefix}CHECK (${conditionSql(constraint.condition, "CHECK")})`;
    case "foreignKey":
      return `${prefix}FOREIGN KEY (${quoted(constraint.columns)}) ${foreignKeySql(constraint.foreignKey)}`;
  }
}

/** A RAISE message: a string as a literal, an expression unbound with its new/old qualifiers. */
function messageSql(message: string | ExprNode): string {
  if (typeof message === "string") return serializeLiteral({ kind: "literal", value: message });
  const { sql, params } = compileExpression(message);
  unbound(params, "A raise() message");
  return sql;
}

function triggerStatementSql(statement: TriggerStatementNode): string {
  switch (statement.kind) {
    case "raise": {
      const action = statement.action.toUpperCase();
      const args = statement.message === undefined ? action : `${action}, ${messageSql(statement.message)}`;
      const where = statement.when === undefined ? "" : ` WHERE ${conditionSql(statement.when, "A raise() WHERE")}`;
      return `SELECT RAISE(${args})${where}`;
    }
    case "insert":
    case "update":
    case "delete":
      return writeSql(statement);
    default:
      return querySql(statement, "A trigger body", false).sql;
  }
}

function ddlSql(node: DdlNode): CompiledSql {
  const temp = (flag: true | undefined) => (flag === true ? "TEMP " : "");
  const ifNotExists = (flag: true | undefined) => (flag === true ? "IF NOT EXISTS " : "");
  switch (node.kind) {
    case "createTable": {
      const head = `CREATE ${temp(node.temp)}TABLE ${ifNotExists(node.ifNotExists)}${objectName(node.name)}`;
      if (node.as !== undefined) {
        const query = querySql(node.as, "CREATE TABLE ... AS", true);
        return { sql: `${head} AS ${query.sql}`, params: query.params };
      }
      if (node.columns.length === 0) throw new PbQueryError(`createTable(${node.name.name}) needs at least one column or as(query)`);
      const options = [...(node.strict === true ? ["STRICT"] : []), ...(node.withoutRowid === true ? ["WITHOUT ROWID"] : [])];
      const body = [...node.columns.map(columnSql), ...node.constraints.map(tableConstraintSql)].join(", ");
      return { sql: `${head} (${body})${options.length === 0 ? "" : ` ${options.join(", ")}`}`, params: {} };
    }
    case "alterTable": {
      const head = `ALTER TABLE ${objectName(node.name)}`;
      const { action } = node;
      switch (action.kind) {
        case "renameTo":
          return { sql: `${head} RENAME TO [[${action.to}]]`, params: {} };
        case "renameColumn":
          return { sql: `${head} RENAME COLUMN [[${action.from}]] TO [[${action.to}]]`, params: {} };
        case "addColumn":
          return { sql: `${head} ADD COLUMN ${columnSql(action.column)}`, params: {} };
        case "dropColumn":
          return { sql: `${head} DROP COLUMN [[${action.column}]]`, params: {} };
        case "addCheck":
          return { sql: `${head} ADD ${constraintName(action.name)}CHECK (${conditionSql(action.condition, "CHECK")})`, params: {} };
        case "dropConstraint":
          return { sql: `${head} DROP CONSTRAINT [[${action.name}]]`, params: {} };
        case "setNotNull":
          return { sql: `${head} ALTER COLUMN [[${action.column}]] SET NOT NULL`, params: {} };
        case "dropNotNull":
          return { sql: `${head} ALTER COLUMN [[${action.column}]] DROP NOT NULL`, params: {} };
      }
      break;
    }
    case "createIndex": {
      const columns = node.columns
        .map((column) => `${"column" in column ? `[[${column.column}]]` : `(${compileDdlExpression(column.expr)})`}${column.collate === undefined ? "" : ` COLLATE ${column.collate}`}${column.order === undefined ? "" : ` ${column.order.toUpperCase()}`}`)
        .join(", ");
      const where = node.where === undefined ? "" : ` WHERE ${conditionSql(node.where, "A partial index WHERE")}`;
      return { sql: `CREATE ${node.unique === true ? "UNIQUE " : ""}INDEX ${ifNotExists(node.ifNotExists)}${objectName(node.name)} ON [[${node.table}]] (${columns})${where}`, params: {} };
    }
    case "createView": {
      const columns = node.columns === undefined ? "" : ` (${quoted(node.columns)})`;
      return { sql: `CREATE ${temp(node.temp)}VIEW ${ifNotExists(node.ifNotExists)}${objectName(node.name)}${columns} AS ${querySql(node.query, "A view", false).sql}`, params: {} };
    }
    case "createTrigger": {
      const event = `${node.event.toUpperCase()}${node.of === undefined ? "" : ` OF ${quoted(node.of)}`}`;
      const when = node.when === undefined ? "" : ` WHEN ${conditionSql(node.when, "A trigger WHEN")}`;
      if (node.body.length === 0) throw new PbQueryError(`createTrigger(${node.name.name}) needs a begin() body`);
      const body = node.body.map((statement) => `${triggerStatementSql(statement)}; `).join("");
      return {
        sql: `CREATE ${temp(node.temp)}TRIGGER ${ifNotExists(node.ifNotExists)}${objectName(node.name)} ${TIMING[node.timing]} ${event} ON [[${node.table}]]${node.forEachRow === true ? " FOR EACH ROW" : ""}${when} BEGIN ${body}END`,
        params: {},
      };
    }
    case "createVirtualTable": {
      const args = node.args.map((arg) =>
        "column" in arg
          ? `${arg.auxiliary === true ? "+" : ""}[[${arg.column}]]${arg.type === undefined ? "" : ` ${arg.type}`}`
          : `${arg.option}=${serializeLiteral(arg.value)}`,
      );
      return { sql: `CREATE VIRTUAL TABLE ${ifNotExists(node.ifNotExists)}${objectName(node.name)} USING ${node.module}${args.length === 0 ? "" : `(${args.join(", ")})`}`, params: {} };
    }
    case "drop":
      return { sql: `DROP ${node.object.toUpperCase()} ${node.ifExists === true ? "IF EXISTS " : ""}${objectName(node.name)}`, params: {} };
  }
  throw new PbQueryError("Unknown schema statement");
}

const pragmaValue = (node: PragmaValueNode): string => (node.kind === "identifier" ? `[[${node.name}]]` : node.kind === "keyword" ? node.name : serializeLiteral(node));

function transactionSql(node: TransactionControlNode): string {
  switch (node.kind) {
    case "begin":
      return node.mode === undefined ? "BEGIN" : `BEGIN ${node.mode.toUpperCase()}`;
    case "commit":
      return "COMMIT";
    case "end":
      return "END";
    case "rollback":
      return "ROLLBACK";
    case "savepoint":
      return `SAVEPOINT [[${node.name}]]`;
    case "release":
      return `RELEASE [[${node.name}]]`;
    case "rollbackTo":
      return `ROLLBACK TO [[${node.name}]]`;
  }
}

function adminSql(node: AdminNode): CompiledSql {
  switch (node.kind) {
    case "attach":
      return { sql: `ATTACH ${serializeLiteral(node.file)} AS [[${node.schema}]]`, params: {} };
    case "detach":
      return { sql: `DETACH [[${node.schema}]]`, params: {} };
    case "vacuum":
      return { sql: `VACUUM${node.schema === undefined ? "" : ` [[${node.schema}]]`}${node.into === undefined ? "" : ` INTO ${serializeLiteral(node.into)}`}`, params: {} };
    case "analyze":
      return { sql: `ANALYZE${node.target === undefined ? "" : ` ${objectName(node.target)}`}`, params: {} };
    case "reindex":
      return { sql: `REINDEX${node.target === undefined ? "" : ` ${objectName(node.target)}`}`, params: {} };
    case "explain": {
      const explained = explainedSql(node.statement);
      return { sql: `EXPLAIN ${node.queryPlan === true ? "QUERY PLAN " : ""}${explained.sql}`, params: explained.params };
    }
    case "pragma": {
      const name = node.schema === undefined ? node.name : `[[${node.schema}]].${node.name}`;
      const arg = node.arg === undefined ? "" : `(${pragmaValue(node.arg)})`;
      return { sql: `PRAGMA ${name}${arg}${node.value === undefined ? "" : ` = ${pragmaValue(node.value)}`}`, params: {} };
    }
  }
}

/** The statement under EXPLAIN: queries and writes keep their bound values, since EXPLAIN binds them. */
function explainedSql(node: SchemaStatementNode["statement"] | SqlQueryNode | WriteNode): CompiledSql {
  switch (node.kind) {
    case "sqlSelect":
    case "sqlCompound":
    case "sqlValues": {
      const { sql, params } = compileQuery(node);
      return { sql, params };
    }
    case "insert":
    case "update":
    case "delete": {
      const { sql, params } = compileWrite(node);
      return { sql, params };
    }
    default:
      return statementSql(node).compiled;
  }
}

function statementSql(node: SchemaStatementNode["statement"]): { compiled: CompiledSql; kind: StatementKind } {
  switch (node.kind) {
    case "begin":
    case "commit":
    case "end":
    case "rollback":
    case "savepoint":
    case "release":
    case "rollbackTo":
      return { compiled: { sql: transactionSql(node), params: {} }, kind: "transactionControl" };
    case "attach":
    case "detach":
    case "vacuum":
    case "analyze":
    case "reindex":
    case "explain":
    case "pragma":
      return { compiled: adminSql(node), kind: "admin" };
    default: {
      const named = node as DdlNode & { readonly temp?: true };
      const schema = named.name.schema;
      if (named.temp === true && schema !== undefined && schema !== "temp") throw new PbQueryError(`A TEMP object lives in the temp schema, not ${schema}`);
      return { compiled: ddlSql(node), kind: "ddl" };
    }
  }
}

/**
 * Renders a schema statement as one SQL statement with its kind: ddl, admin or transactionControl. Values are bound only
 * where SQLite binds them (CREATE TABLE ... AS SELECT, the query or write under EXPLAIN).
 */
export function compileSchema(node: SchemaStatementNode): CompiledSql & { kind: StatementKind } {
  const { compiled, kind } = statementSql(node.statement);
  return { sql: compiled.sql, params: compiled.params, kind };
}

export const {
  createTable,
  alterTable,
  createIndex,
  createView,
  createTrigger,
  createVirtualTable,
  dropTable,
  dropIndex,
  dropView,
  dropTrigger,
  attach,
  detach,
  vacuum,
  analyze,
  reindex,
  explain,
  explainQueryPlan,
  pragmaRead,
  pragmaSet,
  begin,
  commit,
  end,
  rollback,
  savepoint,
  release,
  rollbackTo,
} = createSchemaStart({
  compile: (node) => {
    const { sql, params } = compileSchema(node);
    return { sql, params };
  },
  condition: (node, where) => void conditionSql(node, where),
  expression: (node) => void compileDdlExpression(node),
  query: (node, where, bound) => void querySql(node, where, bound),
  write: (node) => void writeSql(node),
});
