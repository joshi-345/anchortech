import * as fs from 'fs';
import * as path from 'path';
import Parser from 'web-tree-sitter';

export interface ASTDiffResult {
  changes: string[]; // human-readable bullet points
  hasChanges: boolean;
}

export class ASTDiffEngine {
  private isInitialized = false;
  private jsLang: Parser.Language | null = null;
  private tsLang: Parser.Language | null = null;

  async initialize(workspacePath: string): Promise<void> {
    if (this.isInitialized) return;

    // Locate core tree-sitter.wasm
    const possibleCorePaths = [
      path.join(workspacePath, 'node_modules/web-tree-sitter/tree-sitter.wasm'),
      path.resolve(__dirname, '../../node_modules/web-tree-sitter/tree-sitter.wasm'),
      path.resolve(__dirname, '../../../node_modules/web-tree-sitter/tree-sitter.wasm')
    ];

    let coreWasmPath = '';
    for (const p of possibleCorePaths) {
      if (fs.existsSync(p)) {
        coreWasmPath = p;
        break;
      }
    }

    if (!coreWasmPath) {
      throw new Error('Could not find tree-sitter.wasm in node_modules.');
    }

    // Initialize Parser WASM
    await Parser.init({
      locateFile(scriptName: string) {
        if (scriptName === 'tree-sitter.wasm') {
          return coreWasmPath;
        }
        return scriptName;
      }
    });

    // Locate language WASM files
    const langWasmDir = path.join(workspacePath, 'node_modules/tree-sitter-wasms/out');
    const jsWasm = path.join(langWasmDir, 'tree-sitter-javascript.wasm');
    const tsWasm = path.join(langWasmDir, 'tree-sitter-typescript.wasm');

    if (!fs.existsSync(jsWasm) || !fs.existsSync(tsWasm)) {
      throw new Error(`Language WASM files not found in: ${langWasmDir}`);
    }

    this.jsLang = await Parser.Language.load(jsWasm);
    this.tsLang = await Parser.Language.load(tsWasm);
    this.isInitialized = true;
  }

  /**
   * Compares old code and new code structurally using the AST.
   */
  async diff(filePath: string, oldContent: string, newContent: string, workspacePath: string): Promise<ASTDiffResult> {
    await this.initialize(workspacePath);

    const parser = new Parser();
    const ext = path.extname(filePath);
    
    if (ext === '.ts' || ext === '.tsx') {
      parser.setLanguage(this.tsLang!);
    } else {
      parser.setLanguage(this.jsLang!); // Default to JS
    }

    const oldTree = parser.parse(oldContent);
    const newTree = parser.parse(newContent);

    const oldDeclarations = this.extractDeclarations(oldTree.rootNode);
    const newDeclarations = this.extractDeclarations(newTree.rootNode);

    const changes: string[] = [];

    // Compare imports
    const oldImports = Array.from(oldDeclarations.entries()).filter(([_, d]) => d.type === 'import');
    const newImports = Array.from(newDeclarations.entries()).filter(([_, d]) => d.type === 'import');

    const oldImportSources = new Set(oldImports.map(([k]) => k));
    const newImportSources = new Set(newImports.map(([k]) => k));

    // Added imports
    for (const imp of newImportSources) {
      if (!oldImportSources.has(imp)) {
        changes.push(`Added import from '${imp}'`);
      }
    }
    // Removed imports
    for (const imp of oldImportSources) {
      if (!newImportSources.has(imp)) {
        changes.push(`Removed import from '${imp}'`);
      }
    }

    // Compare non-import declarations (functions, classes, variables)
    const oldDecls = new Map(Array.from(oldDeclarations.entries()).filter(([_, d]) => d.type !== 'import'));
    const newDecls = new Map(Array.from(newDeclarations.entries()).filter(([_, d]) => d.type !== 'import'));

    // Added declarations
    for (const [key, val] of newDecls.entries()) {
      if (!oldDecls.has(key)) {
        changes.push(`Added ${val.type} '${val.name}'`);
      }
    }

    // Removed declarations
    for (const [key, val] of oldDecls.entries()) {
      if (!newDecls.has(key)) {
        changes.push(`Removed ${val.type} '${val.name}'`);
      }
    }

    // Modified declarations (matched by identifier/key but content signature differs)
    for (const [key, newVal] of newDecls.entries()) {
      const oldVal = oldDecls.get(key);
      if (oldVal && oldVal.sig !== newVal.sig) {
        changes.push(`Modified ${newVal.type} '${newVal.name}'`);
      }
    }

    return {
      changes,
      hasChanges: changes.length > 0
    };
  }

  private extractDeclarations(root: Parser.SyntaxNode): Map<string, { type: string; name: string; sig: string }> {
    const declarations = new Map<string, { type: string; name: string; sig: string }>();

    for (let i = 0; i < root.childCount; i++) {
      const child = root.child(i)!;
      const type = child.type;

      if (type === 'import_statement' || type === 'import_alias_declaration' || type === 'ambient_declaration') {
        const sourceNode = child.childForFieldName('source');
        if (sourceNode) {
          const source = sourceNode.text.replace(/['"]/g, '');
          declarations.set(source, { type: 'import', name: source, sig: this.cleanNodeText(child) });
        }
      } else if (type === 'function_declaration' || type === 'generator_function_declaration') {
        const nameNode = child.childForFieldName('name');
        if (nameNode) {
          const name = nameNode.text;
          declarations.set(`fn:${name}`, { type: 'function', name, sig: this.cleanNodeText(child) });
        }
      } else if (type === 'class_declaration') {
        const nameNode = child.childForFieldName('name');
        if (nameNode) {
          const name = nameNode.text;
          declarations.set(`class:${name}`, { type: 'class', name, sig: this.cleanNodeText(child) });
        }
      } else if (type === 'lexical_declaration' || type === 'variable_declaration') {
        // Find variable declarators inside
        this.extractDeclarators(child, declarations);
      }
    }

    return declarations;
  }

  private extractDeclarators(node: Parser.SyntaxNode, declarations: Map<string, { type: string; name: string; sig: string }>) {
    // Traverse children to find variable_declarator
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i)!;
      if (child.type === 'variable_declarator') {
        const nameNode = child.childForFieldName('name');
        const valueNode = child.childForFieldName('value');
        if (nameNode) {
          const name = nameNode.text;
          
          // Check if it's a require(...) import
          if (valueNode && valueNode.text.includes('require(')) {
            const reqMatch = valueNode.text.match(/require\(['"]([^'"]+)['"]\)/);
            if (reqMatch) {
              const source = reqMatch[1];
              declarations.set(source, { type: 'import', name: source, sig: this.cleanNodeText(child) });
              continue;
            }
          }

          declarations.set(`var:${name}`, { type: 'variable', name, sig: this.cleanNodeText(child) });
        }
      } else {
        this.extractDeclarators(child, declarations);
      }
    }
  }

  /**
   * Helper to clean the text content of a node by stripping all whitespace and comments.
   * This leaves only the core structural code for signature checking.
   */
  private cleanNodeText(node: Parser.SyntaxNode): string {
    // Strip comments, newlines, spaces, and tabs
    return node.text
      .replace(/\/\/.*$/gm, '') // single-line comments
      .replace(/\/\*[\s\S]*?\*\//g, '') // block comments
      .replace(/\s+/g, ''); // all whitespace
  }
}
