import ts from "typescript";

/** One member, overload or type of a declaration file; its ID is also the ID of its matrix entry. */
export interface DeclaredItem {
  id: string;
  signature: string;
}

const printer = ts.createPrinter({ removeComments: true });

const printNode = (node: ts.Node): string => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, " ").trim();

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** A lone signature keeps the member's ID; every overload of an overloaded member gets its own #n, so none can stand for another. */
function overloadItems(id: string, signatures: readonly string[]): DeclaredItem[] {
  const distinct = unique(signatures);
  return distinct.map((signature, index) => ({ id: distinct.length === 1 ? id : `${id}#${index + 1}`, signature }));
}

function isPublic(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
  return !modifiers.some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword || kind === ts.SyntaxKind.ProtectedKeyword);
}

function memberName(member: ts.ClassElement | ts.TypeElement): string {
  if (ts.isConstructorDeclaration(member)) return "constructor";
  if (ts.isIndexSignatureDeclaration(member)) return "index";
  if (ts.isSetAccessorDeclaration(member)) return `${member.name.getText()}.set`;
  if (member.name === undefined) throw new Error(`unnamed member ${printNode(member)}`);
  return member.name.getText();
}

function isAbstract(node: ts.ClassDeclaration): boolean {
  return (ts.getModifiers(node) ?? []).some(({ kind }) => kind === ts.SyntaxKind.AbstractKeyword);
}

/**
 * The public members and overloads of every class, interface, type and function of the SDK declaration file. Members of
 * an abstract base class are listed under each concrete class that inherits them, because that is where callers reach them.
 */
export function extractSdk(declarations: string): DeclaredItem[] {
  const file = ts.createSourceFile("pocketbase.es.d.ts", declarations, ts.ScriptTarget.ES2022, true);
  const classes = new Map(file.statements.filter(ts.isClassDeclaration).map((node) => [node.name?.text ?? "", node]));
  const declared = new Set(
    file.statements.flatMap((node) => (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) ? [node.name?.text ?? ""] : [])),
  );

  const publicMembers = (node: ts.ClassDeclaration | ts.InterfaceDeclaration): Map<string, string[]> => {
    const own = new Map<string, string[]>();
    for (const member of node.members) {
      if (!isPublic(member)) continue;
      const name = memberName(member);
      own.set(name, [...(own.get(name) ?? []), printNode(member)]);
    }
    for (const clause of node.heritageClauses ?? []) {
      for (const base of clause.types) {
        const baseName = base.expression.getText();
        const baseClass = ts.isClassDeclaration(node) ? classes.get(baseName) : undefined;
        if (baseClass !== undefined && isAbstract(baseClass)) {
          for (const [name, signatures] of publicMembers(baseClass)) if (!own.has(name)) own.set(name, signatures);
        }
        if (!declared.has(baseName)) own.set(`extends.${baseName}`, [`extends ${base.getText()}`]);
      }
    }
    return own;
  };

  const functions = new Map<string, string[]>();
  const items: DeclaredItem[] = [];
  for (const node of file.statements) {
    if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      if (ts.isClassDeclaration(node) && isAbstract(node)) continue;
      const owner = `sdk.${node.name?.text ?? ""}`;
      const members = publicMembers(node);
      if (members.size === 0) items.push({ id: owner, signature: printNode(node) });
      for (const [name, signatures] of members) items.push(...overloadItems(`${owner}.${name}`, signatures));
    } else if (ts.isTypeAliasDeclaration(node)) {
      items.push({ id: `sdk.${node.name.text}`, signature: printNode(node) });
    } else if (ts.isFunctionDeclaration(node)) {
      const name = node.name?.text ?? "";
      functions.set(name, [...(functions.get(name) ?? []), printNode(node)]);
    }
  }
  for (const [name, signatures] of functions) items.push(...overloadItems(`sdk.${name}`, signatures));
  return items;
}

const RECORD_PROXIES = ["ExternalAuth", "MFA", "OTP", "AuthOrigin"];
const JSVM_MODELS = ["App", "Record", "Collection", ...RECORD_PROXIES];

/**
 * The public members and overloads of the core models in the types.d.ts of a PocketBase binary, plus the global Record
 * constructor. The generated file merges each model from many interface blocks, so members come from the type checker. The
 * Record members every auth model inherits are listed under Record only. Index signatures are skipped: the generator adds
 * one to every Go interface.
 */
export function extractJsvm(declarations: string): DeclaredItem[] {
  const fileName = "types.d.ts";
  const file = ts.createSourceFile(fileName, declarations, ts.ScriptTarget.ES2022, true);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost({}),
    getSourceFile: (name) => (name === fileName ? file : undefined),
    fileExists: (name) => name === fileName,
    readFile: (name) => (name === fileName ? declarations : undefined),
  };
  const program = ts.createProgram([fileName], { noLib: true, types: [] }, host);
  const checker = program.getTypeChecker();

  const models = new Map<string, ts.Type>();
  for (const node of file.statements) {
    if (!ts.isModuleDeclaration(node) || node.name.text !== "core" || node.body === undefined || !ts.isModuleBlock(node.body)) continue;
    for (const statement of node.body.statements) {
      if (ts.isInterfaceDeclaration(statement)) models.set(statement.name.text, checker.getTypeAtLocation(statement.name));
    }
  }
  const recordType = models.get("Record");
  if (recordType === undefined) throw new Error("types.d.ts declares no core.Record");
  // Inherited members may come back as instantiated symbols, so they are recognized by their declarations.
  const recordDeclarations = new Set(checker.getPropertiesOfType(recordType).flatMap((member) => member.declarations ?? []));

  const items: DeclaredItem[] = [];
  for (const model of JSVM_MODELS) {
    const type = models.get(model);
    if (type === undefined) throw new Error(`types.d.ts declares no core.${model}`);
    for (const member of checker.getPropertiesOfType(type)) {
      const own = (member.declarations ?? []).filter((declaration) => !RECORD_PROXIES.includes(model) || !recordDeclarations.has(declaration));
      if (own.length > 0) items.push(...overloadItems(`jsvm.${model}.${member.name}`, own.map(printNode)));
    }
  }
  for (const node of file.statements) {
    if (!ts.isVariableStatement(node)) continue;
    for (const { name, type } of node.declarationList.declarations) {
      if (name.getText() !== "Record" || type === undefined || !ts.isTypeLiteralNode(type)) continue;
      items.push(...overloadItems("jsvm.Record.new", type.members.filter(ts.isConstructSignatureDeclaration).map(printNode)));
    }
  }
  return items;
}

/** The IDs that differ between a committed snapshot and the items extracted now, with the kind of difference. */
export function diffItems(committed: readonly DeclaredItem[], actual: readonly DeclaredItem[]): { id: string; difference: string }[] {
  const before = new Map(committed.map((item) => [item.id, item.signature]));
  const now = new Map(actual.map((item) => [item.id, item.signature]));
  return [
    ...committed.filter(({ id }) => !now.has(id)).map(({ id }) => ({ id, difference: "is in the snapshot but not declared" })),
    ...actual.filter(({ id }) => !before.has(id)).map(({ id }) => ({ id, difference: "is declared but not in the snapshot" })),
    ...actual
      .filter(({ id, signature }) => before.has(id) && before.get(id) !== signature)
      .map(({ id, signature }) => ({ id, difference: `is declared as ${signature}` })),
  ];
}
