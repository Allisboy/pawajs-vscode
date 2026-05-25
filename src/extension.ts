// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import * as vscode from 'vscode';
import * as path from 'path';
import * as beautify from 'js-beautify';
import { ComponentRegistry, PropRule } from './componentRegistry'
import { createPropCompletionProvider, createTagCompletionProvider, getActiveComponentTag } from './providers/propCompletion'
import { createPropValidationProvider } from './providers/propValidation';
import { isInsideHtmlTemplate, getPawaExpressionInfo } from './utils';

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export async function activate(context: vscode.ExtensionContext) {
	// console.log('new extension for Pawajs');

	const componentRegistry = new ComponentRegistry();

// --- New Virtual Document Provider Setup ---
// Store content for virtual documents
const virtualDocumentContents = new Map<string, string>();

class PawaJsVirtualTextDocumentProvider implements vscode.TextDocumentContentProvider {
    static scheme = 'pawajs-virtual';

    private _onDidChange = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this._onDidChange.event;

    provideTextDocumentContent(uri: vscode.Uri): string {
        return virtualDocumentContents.get(uri.path) || '';
    }

    update(uri: vscode.Uri, content: string) {
        virtualDocumentContents.set(uri.path, content);
        this._onDidChange.fire(uri);
    }
}

const virtualDocumentProvider = new PawaJsVirtualTextDocumentProvider();
context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(PawaJsVirtualTextDocumentProvider.scheme, virtualDocumentProvider)); //
// --- End New Virtual Document Provider Setup ---

	// Initialize the registry by scanning the workspace
	await componentRegistry.scanWorkspace();
	componentRegistry.watchFiles(context);
	
	const diagnosticCollection = vscode.languages.createDiagnosticCollection('pawajs');
	context.subscriptions.push(diagnosticCollection);

	const validateProps = createPropValidationProvider(componentRegistry);

	// The command has been defined in the package.json file
	// Now provide the implementation of the command with registerCommand
	// The commandId parameter must match the command field in package.json
	const disposable = vscode.commands.registerCommand('pawajs-vscode.helloWorld', () => {
		// The code you place here will be executed every time your command is executed
		// Display a message box to the user
		vscode.window.showInformationMessage('Hello World from pawajs-vscode!');
	});

// Helper to normalize file paths for consistent comparison //
const normalizeFsPath = (fsPath: string): string => path.normalize(fsPath).replace(/\\/g, '/'); //

// Helper to get relative import path //
const getRelativeImportPath = (fromPath: string, toPath: string): string => { //
    const normalizedFrom = normalizeFsPath(fromPath); //
    const normalizedTo = normalizeFsPath(toPath); //
    const fromDir = path.dirname(normalizedFrom);
    
    // 1. Calculate the relative path first to determine if the target is "local"
    const relative = path.relative(fromDir, normalizedTo).replace(/\\/g, '/');

    // 2. If it's a sibling or a child (doesn't start with ..), use the relative path
    // This ensures siblings use './Sibling' instead of an aliased path.
    if (!relative.startsWith('../') && !path.isAbsolute(relative)) {
        let importPath = relative.replace(/\.(ts|js)x?$/, '');
        return importPath.startsWith('.') ? importPath : `./${importPath}`;
    }

    // 3. Otherwise, try to resolve via project aliases
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(toPath));
    if (workspaceFolder) {
        const rootPath = normalizeFsPath(workspaceFolder.uri.fsPath);
        const { pathAliases, baseUrl } = componentRegistry.getProjectConfig();
        
        for (const [alias, targets] of Object.entries(pathAliases)) {
            const target = targets[0].replace(/\*$/, '');
            const aliasKey = alias.replace(/\*$/, '');
            const fullTargetPath = normalizeFsPath(path.resolve(rootPath, baseUrl, target));
            
            if (normalizedTo.startsWith(fullTargetPath)) {
                // Use path.relative to get the remaining path after the alias root.
                // This prevents double slashes (e.g., @//file)
                const subPath = path.relative(fullTargetPath, normalizedTo).replace(/\\/g, '/');
                return (aliasKey + subPath).replace(/\.(ts|js)x?$/, '');
            }
        }
    }
    
    // 4. Fallback for paths outside the current directory tree not covered by aliases
    let importPath = relative.replace(/\.(ts|js)x?$/, '');
    return importPath.startsWith('.') ? importPath : `./${importPath}`;
}; //

// Helper to find the end of the import block for inserting new imports //
const findEndOfImports = (document: vscode.TextDocument): vscode.Position => { //
	let lastImportLine = -1;
	let inMultiLineComment = false;

	for (let i = 0; i < document.lineCount; i++) { //
		const lineText = document.lineAt(i).text;
		const trimmedLine = lineText.trim();

		// Skip empty lines in scanning but don't mark as last import line
		if (trimmedLine === '') continue;

		// Handle multi-line comments
		if (trimmedLine.startsWith('/*')) {
			inMultiLineComment = true;
		}
		if (inMultiLineComment) {
			if (trimmedLine.endsWith('*/')) {
				inMultiLineComment = false;
			}
			lastImportLine = i;
			continue;
		}
		if (trimmedLine.startsWith('//')) {
			lastImportLine = i;
			continue;
		}

		// Only consider actual import statements
		if (trimmedLine.startsWith('import ')) {
			lastImportLine = i;
		} else {
			break;
		}
	}
	return new vscode.Position(lastImportLine + 1, 0);
}; //

// Helper to find the end of the header block (imports + registrations) //
const findEndOfHeader = (document: vscode.TextDocument): vscode.Position => { //
	let lastHeaderLine = -1;
	let inMultiLineComment = false;

	for (let i = 0; i < document.lineCount; i++) { //
		const lineText = document.lineAt(i).text;
		const trimmedLine = lineText.trim();

		if (trimmedLine === '') continue;

		if (trimmedLine.startsWith('/*')) inMultiLineComment = true;
		if (inMultiLineComment) {
			if (trimmedLine.endsWith('*/')) inMultiLineComment = false;
			lastHeaderLine = i;
			continue;
		}
		if (trimmedLine.startsWith('//')) {
			lastHeaderLine = i;
			continue;
		}

		if (trimmedLine.startsWith('import ') || trimmedLine.startsWith('RegisterComponent')) {
			lastHeaderLine = i;
		} else {
			break;
		}
	}
	return new vscode.Position(lastHeaderLine + 1, 0);
}; //

	// Helper to stringify PropRule for useValidateComponent
	function stringifyPropRule(rule: PropRule): string {
		let parts: string[] = [];
		if (rule.type) {
			if (Array.isArray(rule.type)) {
				parts.push(`type: [${rule.type.map(t => `'${t}'`).join(', ')}]`);
			} else {
				parts.push(`type: '${rule.type}'`);
			}
		}
		if (rule.default !== undefined) {
			parts.push(`default: ${JSON.stringify(rule.default)}`);
		}
		if (rule.strict) { parts.push(`strict: true`); }
		return `{ ${parts.join(', ')} }`;
	}

	// Helper to stringify the entire props object for useValidateComponent
	function stringifyPropsObjectForValidation(props: Record<string, PropRule>): string {
		const propEntries = Object.entries(props).map(([propName, rule]) => {
			return `${propName}: ${stringifyPropRule(rule)}`;
		});
		return `{ props: { ${propEntries.join(', ')} } }`;
	}

	// Helper to infer TypeScript type from a string literal value (content inside quotes)
	function inferTypeFromLiteral(value: string): string {
		value = value.trim();

		if (value === 'true' || value === 'false') {
			return 'boolean';
		}
		if (!isNaN(Number(value)) && value !== '') {
			return 'number';
		}
		if (value.startsWith('[') && value.endsWith(']')) {
			try {
				// Attempt to parse as JSON array to infer element types
				const parsed = JSON.parse(value.replace(/'/g, '"'));
				if (Array.isArray(parsed) && parsed.length > 0) {
					const firstElementType = inferTypeFromLiteral(JSON.stringify(parsed[0]));
					return `Array<${firstElementType}>`;
				}
			} catch (e) {
			}
			return 'any[]';
		}
		if (value.startsWith('{') && value.endsWith('}')) {
			return 'Record<string, any>';
		}
		return 'string';
	}

	// Command to insert component import and registration
	const insertComponentCommand = vscode.commands.registerCommand(
		'pawajs-vscode.insertComponent',
		async (
			componentName: string,
			componentFilePath: string,
			currentDocumentUri: vscode.Uri,
			isLazy: boolean,
			componentTagName: string // Kebab-case tag name
		) => {
			const document = await vscode.workspace.openTextDocument(currentDocumentUri);
			const edit = new vscode.WorkspaceEdit();
			let importLine = '';
			let registrationLine = '';
			let pawajsLine = '';
			let needsRegisterComponentImport = false;
			const importInsertPosition = findEndOfImports(document); 
			const headerEndPosition = findEndOfHeader(document); 
            
            // Use the entire document text to check for existing imports/registrations
            const fullDocumentText = document.getText(); 

			const relativeImportPath = getRelativeImportPath(document.uri.fsPath, componentFilePath);
			const componentDefinition = componentRegistry.getComponent(componentTagName);

			// 1. Handle Import Statement (Sync only)
			if (!isLazy) {
				const anyImportRegex = new RegExp(`\\bimport\\s*\\{[^}]*\\b${componentName}\\b[^}]*\\}\\s*from`, 'g');
				const alreadyImported = anyImportRegex.test(fullDocumentText); // Check against full document

				const escapedPath = relativeImportPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const importRegex = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*['"]${escapedPath}(?:\\.[jt]sx?)?['"]`, 'g');
				const importMatch = importRegex.exec(fullDocumentText); // Check against full document

				if (importMatch) {
					const importedMembers = importMatch[1].split(',').map(m => m.trim()).filter(Boolean); // Filter out empty strings
					if (!importedMembers.includes(componentName)) {
						const closingBraceOffset = importMatch.index + importMatch[0].lastIndexOf('}');
						const insertPos = document.positionAt(closingBraceOffset);
						const prefix = importMatch[1].trim().length > 0 ? ', ' : ''; // Add comma if there are existing imports
						edit.insert(document.uri, insertPos, `${prefix}${componentName}`);
					}
				} else if (!alreadyImported) {
					importLine = `import { ${componentName} } from '${relativeImportPath}';\n`;
				}
			}

			// 2. Handle RegisterComponent Call
			if (isLazy) {
				// Escape path for regex and look for an existing lazy registration for the same file
				const escapedPath = relativeImportPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const lazyRegex = new RegExp(`RegisterComponent\\.lazy\\s*\\(\\s*(\\[[^\\]]*\\]|'[^']*'|"[^"]*")\\s*,\\s*\\(\\s*\\)\\s*=>\\s*import\\s*\\(\\s*['"]${escapedPath}(?:\\.[jt]sx?)?['"]\\s*\\)\\s*\\)`, 'g'); // Check against full document
				const lazyMatch = lazyRegex.exec(fullDocumentText);
				if (lazyMatch) {
					const currentArgs = lazyMatch[1];
					// Only add if not already registered
					if (!currentArgs.includes(`'${componentName}'`) && !currentArgs.includes(`"${componentName}"`) && !currentArgs.includes(componentName)) { // Check for identifier too
						if (currentArgs.startsWith('[')) {
							// Append to existing array: ['A'] -> ['A', 'ComponentName']
							const closingBracketOffset = lazyMatch.index + lazyMatch[0].indexOf(']');
							const insertPos = document.positionAt(closingBracketOffset);
							const prefix = currentArgs.slice(1, -1).trim().length > 0 ? ", " : ""; // Add comma if there are existing items
							edit.insert(document.uri, insertPos, `${prefix}'${componentName}'`);
						} else {
							// Convert single string to array: 'A' -> ['A', 'ComponentName']
							const startArgsOffset = lazyMatch.index + lazyMatch[0].indexOf(currentArgs);
							const endArgsOffset = startArgsOffset + currentArgs.length;
							const existingName = currentArgs.replace(/['"]/g, '');
							edit.replace(document.uri, new vscode.Range(document.positionAt(startArgsOffset), document.positionAt(endArgsOffset)), `['${existingName}', '${componentName}']`);
						}
					}
				} else {
					// New lazy registration using array syntax
					registrationLine = `RegisterComponent.lazy(['${componentName}'], () => import('${relativeImportPath}'));\n`;
				}
			} else {
				// Find existing RegisterComponent sync call (not .lazy)
				const syncRegex = /(?<!\.)RegisterComponent\s*\(([\s\S]*?)\)/g;
				const syncMatch = syncRegex.exec(fullDocumentText); // Check against full document

				if (syncMatch) {
					const args = syncMatch[1].split(',').map(a => a.trim());
					if (!args.includes(componentName) && !args.includes(`'${componentName}'`) && !args.includes(`"${componentName}"`)) {
						const closingParenOffset = syncMatch.index + syncMatch[0].lastIndexOf(')');
						const insertPos = document.positionAt(closingParenOffset);
						const prefix = syncMatch[1].trim().length > 0 ? ', ' : ''; // Add comma if there are existing components
						edit.insert(document.uri, insertPos, `${prefix}${componentName}`);
					}
				} else {
					registrationLine = `RegisterComponent(${componentName});\n`;
					needsRegisterComponentImport = true;
				}
			}

			// 3. Handle useValidateComponent Call

			// Consolidate and apply new imports to 'pawajs'
			let pawajsImportsToAdd: string[] = [];
			if (needsRegisterComponentImport) pawajsImportsToAdd.push('RegisterComponent');

			if (pawajsImportsToAdd.length > 0) {
				const pawajsImportRegex = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*['"]pawajs['"]`, 'g');
				let pawajsImportMatch = pawajsImportRegex.exec(fullDocumentText); // Check against full document

				if (pawajsImportMatch) {
					const importedMembers = pawajsImportMatch[1].split(',').map(m => m.trim()).filter(Boolean); // Filter out empty strings
					const filteredToAdd = pawajsImportsToAdd.filter(m => !importedMembers.includes(m));
					if (filteredToAdd.length > 0) {
					const closingBraceOffset = pawajsImportMatch.index + pawajsImportMatch[0].lastIndexOf('}');
						const prefix = importedMembers.length > 0 ? ', ' : '';
						const insertPos = document.positionAt(closingBraceOffset);
						edit.insert(document.uri, insertPos, `${prefix}${filteredToAdd.join(', ')}`);
					}
				} else {
					pawajsLine = `import { ${pawajsImportsToAdd.join(', ')} } from 'pawajs';\n`;
				}	
			}

			// 1. Insert imports at the end of the import block
			if (importLine || pawajsLine) {
				const content = importLine + pawajsLine;
				const isAtStart = importInsertPosition.line === 0;
				const formatted = isAtStart ? `${content}\n` : `\n${content}`;
				edit.insert(document.uri, importInsertPosition, formatted);
			}

			// 2. Insert registration at the end of the header block (imports + registrations)
			if (registrationLine) {
				const isAtStart = headerEndPosition.line === 0;
				const formatted = isAtStart ? `${registrationLine}\n` : `\n${registrationLine}`;
				edit.insert(document.uri, headerEndPosition, formatted);
			}

			await vscode.workspace.applyEdit(edit);
			}
			
	)

// When cursor is inside @{...}, create a virtual .ts file
// with the component's useInsert scope and get TS completions from it
const updateVirtualDoc = (
    document: vscode.TextDocument,
    insertScope: Record<string, string>,
    expressionText: string
) => {
    const virtualUri = vscode.Uri.parse(`${PawaJsVirtualTextDocumentProvider.scheme}:/${document.fileName}.pawa.ts`);

    
    // Extract imports from the original document to provide type context
    const importEnd = findEndOfImports(document);
    const imports = document.getText(new vscode.Range(new vscode.Position(0, 0), importEnd));

    const scopeLines = Object.entries(insertScope)
        .map(([k, v]) => `declare const ${k}: ${v};`);
    
    const header = [
        'declare interface State<T> { value: T; }', // Declare State interface for virtual document
        imports,
        ...scopeLines,
        ''
    ].join('\n');

    const content = header + expressionText;
    virtualDocumentProvider.update(virtualUri, content);
    return header.split('\n').length - 1;
}

	/**
	 * Converts a kebab-case string to camelCase.
	 */
	function kebabToCamelCase(kebab: string): string {
		return kebab.replace(/-([a-z])/g, (g) => g[1].toUpperCase());
	}

	// Robust type mapping from PawaJS definitions to TypeScript
	const mapPawaToTs = (pawaType: string | string[]): string => {
		const types = Array.isArray(pawaType) ? pawaType : [pawaType];
		return types.map(t => {
			if (typeof t !== 'string') return 'any';
			if(t.startsWith('()=>')) return 'Function'
			const mapping: Record<string, string> = {
				'string': 'string', 'number': 'number', 'boolean': 'boolean',
				'array': 'any[]', 'object': 'Record<string, any>', 'any': 'any', 'function': 'Function'
			};
			return mapping[t.toLowerCase()] || t; // Passthrough interface names
		}).join(' | ');
	};

	function updateDiagnostics(document: vscode.TextDocument) {
		diagnosticCollection.set(document.uri, validateProps(document));
	}

	const codeActionProvider = vscode.languages.registerCodeActionsProvider(
    ['typescript', 'javascript'],
    {
        provideCodeActions(document, range, context) {
            const actions: vscode.CodeAction[] = []
            
            context.diagnostics
                .filter(d => d.message.includes('missing required prop'))
                .forEach(diagnostic => {
                    const propMatch = diagnostic.message.match(/missing required prop: '(\w+)'/)
                    if (!propMatch) return
                    
                    const propName = propMatch[1]
                    const action = new vscode.CodeAction(
                        `Add required prop :${propName}=""`,
                        vscode.CodeActionKind.QuickFix
                    )
                    action.diagnostics = [diagnostic]
                    action.edit = new vscode.WorkspaceEdit()
                    
                    // Insert the prop after the tag name
                    action.edit.insert(
                        document.uri,
                        diagnostic.range.end,
                        ` :${propName}="$1"`
                    )
                    actions.push(action)
                })
            
            return actions
        }
    },
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
)

	// Hover provider for TS expressions inside @{}
	const embeddedTsHoverProvider = vscode.languages.registerHoverProvider(
		['typescript', 'javascript'],
		{
			async provideHover(document, position) {
				if (!isInsideHtmlTemplate(document, position)) return undefined;

				const exprInfo = getPawaExpressionInfo(document, position);
				if (!exprInfo) return undefined;

				const { expression: expressionText, startOffset: expressionStart } = exprInfo;
				const text = document.getText();
				const insertScope: Record<string, string> = {};
				const componentMatch = [...text.substring(0, expressionStart).matchAll(/(?:export\s+)?(?:const|let|var|function)\s+([A-Z][A-Za-z0-9_]*)/g)].pop();

				// Determine if the current expression is part of a state- attribute
				// Look backwards from expressionStart to find the attribute name
				const preExpressionText = text.substring(0, expressionStart);
				// Find the last character before the expression, which should be the opening quote of the attribute value
				const lastCharBeforeExpression = preExpressionText.slice(-1);
				const lastQuoteIndex = preExpressionText.lastIndexOf(lastCharBeforeExpression);

				// Regex to find state- attributes ending right before the quote
				// This ensures we are looking at the attribute that contains the current expression
				const stateAttributeNameMatch = preExpressionText.substring(0, lastQuoteIndex).match(/(\s+)(state-[\w-]+)\s*=\s*$/);

				if (stateAttributeNameMatch) {
					const attrName = stateAttributeNameMatch[2]; // e.g., "state-count"
					const stateVarName = attrName.substring(6); // e.g., "count"
					// The expressionText is the value inside the quotes
					let inferredType = inferTypeFromLiteral(expressionText);
					// PawaJS $state creates a State<T> object, so declare it as such
					insertScope[stateVarName] = `State<${inferredType}>`;
					// Also add the State interface declaration to the virtual document
					// This is handled in updateVirtualDoc, but the type needs to be available.
					// No need to add it here, just ensure the variable is in scope.
				} else {
				
				if (componentMatch) {
					const component = componentRegistry.getComponent(componentMatch[1]);
					if (component) {
						Object.entries(component.props).forEach(([name, rule]) => {
							// Props are exposed as getters in the template scope
							insertScope[name] = `() => ${mapPawaToTs(rule.type)}`;
						});
						if (component.insertScope) {
							Object.entries(component.insertScope).forEach(([name, type]) => {
								if (!insertScope[name]) insertScope[name] = mapPawaToTs(type);
							});
						}
					}
				}
				}

				const virtualUri = vscode.Uri.parse(`${PawaJsVirtualTextDocumentProvider.scheme}:/${document.fileName}.pawa.ts`);
				const lineOffset = updateVirtualDoc(document, insertScope, expressionText);
				const startPosInDoc = document.positionAt(expressionStart);
				const virtualPosition = new vscode.Position(lineOffset + (position.line - startPosInDoc.line), position.line === startPosInDoc.line ? position.character - startPosInDoc.character : position.character);

				const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', virtualUri, virtualPosition);
				if (!hovers || hovers.length === 0) return undefined;

				const hover = hovers[0];
				if (hover.range) {
					const mapPos = (vPos: vscode.Position) => {
						if (vPos.line < lineOffset) return document.positionAt(expressionStart);
						let off = 0; const lines = expressionText.split('\n');
						for (let i = 0; i < (vPos.line - lineOffset) && i < lines.length; i++) off += lines[i].length + 1;
						return document.positionAt(expressionStart + off + vPos.character);
					};
					hover.range = new vscode.Range(mapPos(hover.range.start), mapPos(hover.range.end));
				}
				return hover;
			}
		}
	);

	context.subscriptions.push(
		vscode.workspace.onDidOpenTextDocument(doc => updateDiagnostics(doc)),
		vscode.workspace.onDidChangeTextDocument(e => updateDiagnostics(e.document)),
		vscode.workspace.onDidSaveTextDocument(doc => updateDiagnostics(doc))
	);
	if (vscode.window.activeTextEditor) updateDiagnostics(vscode.window.activeTextEditor.document);

	// Add hover support for PawaJS reactive syntax and directives
	const hoverProvider = vscode.languages.registerHoverProvider(
		['typescript', 'javascript'],
		{
			provideHover(document, position) {
				// Allow hyphens, dots, and brackets in the "word"
				const range = document.getWordRangeAtPosition(position, /[:@\w\.\-\[\]]+/);
				if (!range) return undefined;
				const word = document.getText(range);

				const documentation: { [key: string]: string } = {
					'if': '**PawaJS Directive**: Conditionally renders an element based on a boolean value.',
					'for-each': '**PawaJS Directive**: Iterates over an array. Use `@{item()}` to access values.',
					'else': '**PawaJS Directive**: Companion to `if` for alternative rendering.',
					'useInsert': '**PawaJS Hook**: Exposes local variables or state to the `html` template literal.',
					'switch': '**PawaJS Directive**: Conditional rendering based on a variable value.',
					'case': '**PawaJS Directive**: Defines a branch for a `switch` block.',
					'key': '**PawaJS Directive**: Uniquely identifies an element/component to optimize reactive updates or trigger re-mounts.',
					's-default': '**PawaJS Directive**: The fallback branch for a `switch` block. Use on an element following cases.',
					'mount': '**PawaJS Directive**: Executes JavaScript logic when the element is mounted to the DOM.',
					'unmount': '**PawaJS Directive**: Executes JavaScript logic when the element is removed from the DOM.',
					'ref': '**PawaJS Directive**: Binds the DOM element to a variable or a `useRef` hook.',
					'is-exit': '**PawaJS Directive**: Delays element removal until CSS animations or transitions are finished.',
					'for-key': '**PawaJS Attribute**: Used within `for-each` to provide a unique identity to list items using `{{exp}}`.',
					'prevent': '**PawaJS Modifier**: Calls `event.preventDefault()` before executing the handler.',
					'stop': '**PawaJS Modifier**: Calls `event.stopPropagation()` to prevent the event from bubbling.',
					'self': '**PawaJS Modifier**: Only triggers if the event was dispatched on the element itself.',
					'not-self': '**PawaJS Modifier**: Only triggers if the event was NOT dispatched on the element itself.',
					'once': '**PawaJS Modifier**: The handler will only be triggered at most once.',
					'capture': '**PawaJS Modifier**: Uses capture mode when adding the event listener.',
					'passive': '**PawaJS Modifier**: Uses a passive event listener for better scroll performance.',
					'exact': '**PawaJS Modifier**: Only triggers if the exact combination of system modifiers is pressed.',
					'ctrl': '**System Modifier**: Triggered when the Ctrl key is pressed.',
					'alt': '**System Modifier**: Triggered when the Alt key is pressed.',
					'shift': '**System Modifier**: Triggered when the Shift key is pressed.',
					'meta': '**System Modifier**: Triggered when the Meta (Command/Windows) key is pressed.',
					'debounce': '**Execution Modifier**: Delays execution until a specified time (default 300ms) has passed since the last event.',
					'throttle': '**Execution Modifier**: Ensures the handler is called at most once per specified duration (default 300ms).',
					'enter': '**Key Alias**: Filters for the "Enter" key.',
					'esc': '**Key Alias**: Filters for the "Escape" key.',
					'tab': '**Key Alias**: Filters for the "Tab" key.',
					'space': '**Key Alias**: Filters for the Space bar.',
					'left': '**Mouse/Key Alias**: Filters for Left Mouse click or Left Arrow key.',
					'right': '**Mouse/Key Alias**: Filters for Right Mouse click or Right Arrow key.',
					'middle': '**Mouse Alias**: Filters for the Middle Mouse button.',
					'wheel-up': '**Wheel Modifier**: Filters for upward scroll direction.',
					'wheel-down': '**Wheel Modifier**: Filters for downward scroll direction.',
					'dirty': '**Form Modifier**: Only triggers if the input element has a value.',
					'pristine': '**Form Modifier**: Only triggers if the input element is empty.',
					'valid': '**Form Modifier**: Only triggers if the element passes HTML validation.',
					'invalid': '**Form Modifier**: Only triggers if the element fails HTML validation.',
					'useRef': '**PawaJS Hook**: Creates a reference to a DOM element. Access via `ref.value` after mount.',
'$state': '**PawaJS Primitive**: Creates reactive state. Access/set via `.value`. Supports async, localStorage, and computed modes.',
'forwardProps': '**PawaJS Hook**: Forwards unconsumed props to the `--` element in the template.',
'runEffect': '**PawaJS Hook**: Runs a side effect. `null` = onMount, `number` = beforeMount, `array` = watch, `object` = reactive.',
'setContext': '**PawaJS Hook**: Creates a typed context handle for passing data to descendant components.',
'useContext': '**PawaJS Hook**: Consumes context created by `setContext` in a parent component.',
'useServer': '**PawaJS Hook**: Access server-serialized data on the client via the CRM protocol.',
'useAsync': '**PawaJS Hook**: Enables async component rendering with optional suspense HTML.',
'stateWatch': '**PawaJS Primitive**: Watches state or getter functions reactively. Returns a cleanup function.',
'RegisterComponent': '**PawaJS API**: Registers components for use in templates.',
'html': '**PawaJS Tag**: Tagged template literal for component templates. Enables syntax highlighting and tooling.',
'PawaCustomEvent': '**PawaJS API**: Registers a custom event with full modifier support.',
'state-': '**PawaJS Directive**: Declares inline reactive state on an element. e.g. `state-count="0"`',
'window': '**PawaJS Modifier**: Attaches the event listener to the window object.',
's-pawa-avoid': '**PawaJS Attribute**: Tells PawaJS to skip processing this element and its children.',
'pawa-avoid': '**PawaJS Attribute**: Alias for `s-pawa-avoid`.',
'--': '**PawaJS Attribute**: Marks the element that receives forwarded props via `forwardProps`.',
'p:c': '**PawaJS CRM**: Marks a component boundary for server-client state continuation.',
}
				

				if (documentation[word]) {
					return new vscode.Hover(new vscode.MarkdownString(documentation[word]));
				}

				// Smart detection for modifiers within dot-separated event strings (e.g., on-click.prevent.stop)
				if (word.match(/^(on|out|after|every)-/)) {
					const offset = document.offsetAt(position) - document.offsetAt(range.start);
					const parts = word.split('.');
					let currentPos = 0;

					for (const part of parts) {
						if (offset >= currentPos && offset <= currentPos + part.length) {
							// Determine if we are hovering over a modifier or the base event
							const cleanPart = part.replace(/^(on|out|after|every)-/, '');
							
							if (documentation[cleanPart]) {
								return new vscode.Hover(new vscode.MarkdownString(documentation[cleanPart]));
							}
							break;
						}
						currentPos += part.length + 1; // +1 for the dot
					}

					// Fallback to generic event description if no specific modifier documentation matches the part
					if (word.startsWith('on-')) return new vscode.Hover(new vscode.MarkdownString(`**PawaJS Event Directive**: Attaches a listener for the \`${word.replace('on-', '')}\` event.`));
					if (word.startsWith('out-')) return new vscode.Hover(new vscode.MarkdownString(`**PawaJS Outside Event Directive**: Triggers logic when the \`${word.replace('out-', '')}\` event occurs outside this element.`));
					if (word.startsWith('after-')) return new vscode.Hover(new vscode.MarkdownString(`**PawaJS Timer Directive**: Executes logic once after the specified milliseconds \`after-[ms]="..."\`.`));
					if (word.startsWith('every-')) return new vscode.Hover(new vscode.MarkdownString(`**PawaJS Interval Directive**: Repeatedly executes logic every specified milliseconds \`every-[ms]="..."\`.`));
				}

				// --- New Prop Hover Logic ---
				if (isInsideHtmlTemplate(document, position)) {
					const activeTag = getActiveComponentTag(document, position);
					if (activeTag) {
						const component = componentRegistry.getComponent(activeTag);
						if (component) {
							let cleanPropName = word;
							if (cleanPropName.startsWith(':')) cleanPropName = cleanPropName.substring(1);
							
							let mappedName = cleanPropName.split('.')[0]; // remove modifiers
							if (mappedName === 'class') mappedName = 'className';
							if (mappedName === 'default') mappedName = 'defaultValue';
							
							const rule = component.props[mappedName] || component.props[kebabToCamelCase(mappedName)];
							if (rule) {
								const markdown = new vscode.MarkdownString();
								const typeStr = Array.isArray(rule.type) ? rule.type.join(' | ') : rule.type;
								markdown.appendMarkdown(`**Component Prop**: \`${word}\`\n\n`);
								markdown.appendMarkdown(`**Type**: \`${typeStr}\`\n\n`);
								markdown.appendMarkdown(`**Requirement**: ${rule.strict ? '⚠️ **Required**' : 'Optional'}`);
								return new vscode.Hover(markdown);
							}
						}
					}
				}

				// --- New PawaJS Component Hover Logic ---
				// Check if the hovered word is a registered component tag
				// Also ensure we are inside an HTML template to avoid false positives in TS/JS code
				if (isInsideHtmlTemplate(document, position)) {
					const component = componentRegistry.getComponent(word);
					if (component) {
						const markdown = new vscode.MarkdownString();
						markdown.appendMarkdown(`**PawaJS Component**: \`<${component.tagName}>\`\n\n`);
						markdown.appendMarkdown(`**Component Name**: \`${component.name}\`\n\n`);

						// Add props documentation
						if (Object.keys(component.props).length > 0) {
							markdown.appendMarkdown('**Props**:\n');
							for (const propName in component.props) {
								const rule = component.props[propName];
								const typeStr = Array.isArray(rule.type) ? rule.type.join(' | ') : rule.type;
								let propDoc = `- \`${propName}\`: \`${typeStr}\``;
								if (rule.default !== undefined) {
									propDoc += ` (Default: \`${rule.default}\`)`;
								}
								if (rule.strict) {
									propDoc += ` (Required)`;
								}
								markdown.appendMarkdown(`${propDoc}\n`);
							}
						} else {
							markdown.appendMarkdown('No explicit props defined.\n');
						}

						// Add Template Scope documentation (from useInsert)
						if (component.insertScope && Object.keys(component.insertScope).length > 0) {
							markdown.appendMarkdown('\n**Template Scope (`useInsert`)**:\n');
							Object.keys(component.insertScope).forEach(varName => {
								markdown.appendMarkdown(`- \`${varName}\`\n`);
							});
						}

						// Add "Go to Definition" link
						const fileUri = vscode.Uri.file(component.filePath);
						const commandUri = vscode.Uri.parse(
							`command:vscode.open?${encodeURIComponent(JSON.stringify(fileUri))}`
						);
						markdown.appendMarkdown(`\nGo to Definition`);
						markdown.isTrusted = true; // Allow commands in Markdown

						return new vscode.Hover(markdown);
					}
				}

				return undefined;
			}
		}
	);

	// Add Formatting Support for html` ... ` templates
	const formattingProvider = vscode.languages.registerDocumentFormattingEditProvider(
		['typescript', 'javascript'],
		{
			provideDocumentFormattingEdits(document: vscode.TextDocument): vscode.TextEdit[] {
				const edits: vscode.TextEdit[] = [];
				const originalText = document.getText();
				const text = originalText.replace(/\\`/g, '@@');
				// Regex to find html` content `, correctly handling nested backticks within interpolations
				// This regex attempts to match the entire template literal, allowing for backticks inside interpolations.
				const htmlTemplateRegex = /html\s*`((?:[^`\\]|\\.|`[\s\S]*?`|\$\{[\s\S]*?\})*)`/g;
				let match;

				while ((match = htmlTemplateRegex.exec(text)) !== null) {
					const templateStartOffset = match.index + match[0].indexOf(match[1]);
					const innerContent = originalText.substring(templateStartOffset, templateStartOffset + match[1].length);
					const startPos = document.positionAt(templateStartOffset);
					const endPos = document.positionAt(templateStartOffset + innerContent.length);

					const lines = innerContent.split('\n');
					if (lines.length > 1) {
						const baseIndent = ' '.repeat(document.positionAt(match.index).character);
						
						const beautified = beautify.html(innerContent, {
							indent_size: 4,
							indent_char: ' ',
							max_preserve_newlines: 1,
							preserve_newlines: true,
							indent_inner_html: false, // Start top-level tags at column 0 for easier re-indenting
							wrap_line_length: 0,
							extra_liners: []
						});

						const formatted = beautified.split('\n')
							.map(line => line.trim() ? baseIndent + line : '')
							.join('\n');

						if (formatted !== innerContent) {
							edits.push(vscode.TextEdit.replace(new vscode.Range(startPos, endPos), formatted));
						}
					}
				}
				return edits;
			}
		}
	);
	const completionProvider = vscode.languages.registerCompletionItemProvider(
    ['typescript', 'javascript'],
    {
		
        provideCompletionItems(document, position) {
            // Only inside html`...`
            if (!isInsideHtmlTemplate(document, position)) return []
            
            const lineText = document.lineAt(position).text
            const charBefore = lineText.substring(0, position.character)
            
            // After on- → suggest event names
            if (charBefore.match(/on-[\w]*$/)) {
                return [
                    'click', 'dblclick', 'contextmenu',
                    'input', 'change', 'submit', 'reset',
                    'keydown', 'keyup', 'keypress',
                    'mouseenter', 'mouseleave', 'mouseover', 'mouseout', 'mousedown', 'mouseup', 'mousemove',
                    'focus', 'blur', 'focusin', 'focusout',
                    'scroll', 'wheel',
                    'drag', 'dragstart', 'dragend', 'dragover', 'dragenter', 'dragleave', 'drop',
                    'copy', 'cut', 'paste',
                    'touchstart', 'touchend', 'touchmove', 'touchcancel',
                    'load', 'error', 'resize'
                ]
                    .map(e => new vscode.CompletionItem(e, vscode.CompletionItemKind.Event))
            }
            if (charBefore.match(/out-[\w]*$/)) {
                return [
                    'click', 'dblclick', 'contextmenu',
                    'input', 'change', 'submit', 'reset',
                    'keydown', 'keyup', 'keypress',
                    'mouseenter', 'mouseleave', 'mouseover', 'mouseout', 'mousedown', 'mouseup', 'mousemove',
                    'focus', 'blur', 'focusin', 'focusout',
                    'scroll', 'wheel',
                    'drag', 'dragstart', 'dragend', 'dragover', 'dragenter', 'dragleave', 'drop',
                    'copy', 'cut', 'paste',
                    'touchstart', 'touchend', 'touchmove', 'touchcancel',
                    'load', 'error', 'resize'
                ]
                    .map(e => new vscode.CompletionItem(e, vscode.CompletionItemKind.Event))
            }
            
            // After . on an event → suggest modifiers
            if (charBefore.match(/on-[\w]+(\.\w+)*\.$/)) {
                return ['prevent', 'stop', 'self', 'not-self', 'once', 'capture', 'passive',
                        'ctrl', 'alt', 'shift', 'meta', 'exact',
                        'debounce', 'throttle', 'window',
                        'enter', 'esc', 'tab', 'space',
                        'left', 'right', 'middle', 'wheel-up', 'wheel-down',
                        'dirty', 'pristine', 'valid', 'invalid']
                    .map(m => {
                        const item = new vscode.CompletionItem(m, vscode.CompletionItemKind.Keyword)
                        item.detail = 'PawaJS modifier'
                        return item
                    })
            }
            if (charBefore.match(/out-[\w]+(\.\w+)*\.$/)) {
                return ['prevent', 'stop', 'self', 'not-self', 'once', 'capture', 'passive',
                        'ctrl', 'alt', 'shift', 'meta', 'exact',
                        'debounce', 'throttle', 'window',
                        'enter', 'esc', 'tab', 'space',
                        'left', 'right', 'middle', 'wheel-up', 'wheel-down',
                        'dirty', 'pristine', 'valid', 'invalid']
                    .map(m => {
                        const item = new vscode.CompletionItem(m, vscode.CompletionItemKind.Keyword)
                        item.detail = 'PawaJS modifier'
                        return item
                    })
            }
            
            // New: After state-name=" or state-name=' → suggest common values
            const stateAttrValueMatch = charBefore.match(/state-[\w-]+=\s*['"]$/);
            if (stateAttrValueMatch) {
                return [
                    { label: '0', detail: 'Number', insertText: '0', kind: vscode.CompletionItemKind.Constant },
                    { label: "''", detail: 'String', insertText: "''", kind: vscode.CompletionItemKind.Constant },
                    { label: 'true', detail: 'Boolean', insertText: 'true', kind: vscode.CompletionItemKind.Constant },
                    { label: 'false', detail: 'Boolean', insertText: 'false', kind: vscode.CompletionItemKind.Constant },
                    { label: '[]', detail: 'Array', insertText: '[]', kind: vscode.CompletionItemKind.Constant },
                    { label: '{}', detail: 'Object', insertText: '{}', kind: vscode.CompletionItemKind.Constant },
                ].map(item => {
                    const completionItem = new vscode.CompletionItem(item.label, item.kind);
                    completionItem.detail = item.detail;
                    completionItem.insertText = new vscode.SnippetString(item.insertText);
                    return completionItem;
                });
            }
            
            return []
        }
    },
    '.', '-'  // trigger characters
)
// Re-use TS language features inside @{} expressions
const embeddedTsProvider = vscode.languages.registerCompletionItemProvider(
    ['typescript', 'javascript'],
    {
        async provideCompletionItems(document, position) {
            if (!isInsideHtmlTemplate(document, position)) return undefined; //
            
            const exprInfo = getPawaExpressionInfo(document, position);
            if (!exprInfo) return undefined;

            const { expression: expressionText, startOffset: expressionStart } = exprInfo;
            const text = document.getText();

            // Identify the component scope to provide local variables/props
            const insertScope: Record<string, string> = {};
            const componentMatch = [...text.substring(0, expressionStart).matchAll(/(?:export\s+)?(?:const|let|var|function)\s+([A-Z][A-Za-z0-9_]*)/g)].pop();
            
            // Determine if the current expression is part of a state- attribute
            const preExpressionText = text.substring(0, expressionStart);
            const lastCharBeforeExpression = preExpressionText.slice(-1);
            const lastQuoteIndex = preExpressionText.lastIndexOf(lastCharBeforeExpression);
            const stateAttributeNameMatch = preExpressionText.substring(0, lastQuoteIndex).match(/(\s+)(state-[\w-]+)\s*=\s*$/);

            if (stateAttributeNameMatch) {
                const attrName = stateAttributeNameMatch[2];
                const stateVarName = attrName.substring(6);
                let inferredType = inferTypeFromLiteral(expressionText);
                insertScope[stateVarName] = `State<${inferredType}>`;
            } else if (componentMatch) {
                const component = componentRegistry.getComponent(componentMatch[1]);
                if (component) {
                    Object.entries(component.props).forEach(([name, rule]) => {
                        insertScope[name] = `() => ${mapPawaToTs(rule.type)}`;
                    });

                    if (component.insertScope) {
                        Object.entries(component.insertScope).forEach(([varName, type]) => {
                            if (!insertScope[varName]) {
                                insertScope[varName] = mapPawaToTs(type);
                            }
                        });
                    }
                }
            }

            const virtualUri = vscode.Uri.parse(`${PawaJsVirtualTextDocumentProvider.scheme}:/${document.fileName}.pawa.ts`);
            const lineOffset = updateVirtualDoc(document, insertScope, expressionText);

            // Calculate virtual position
            const startPos = document.positionAt(expressionStart);
            const relLine = position.line - startPos.line;
            const relChar = relLine === 0 ? position.character - startPos.character : position.character;
            const virtualPosition = new vscode.Position(lineOffset + relLine, relChar);

            // Request completions from the TypeScript language service
            const completions = await vscode.commands.executeCommand<vscode.CompletionList>( //
                'vscode.executeCompletionItemProvider', //
                virtualUri, //
                virtualPosition //
            );

            if (!completions || completions.items.length === 0) { //
                return undefined;
            }

            // Map the completion items back to the original document's range
            const mappedItems = completions.items.map(item => { //
				const mapPos = (vPos: vscode.Position) => {
					if (vPos.line < lineOffset) return document.positionAt(expressionStart);
					let off = 0; const lines = expressionText.split('\n');
					for (let i = 0; i < (vPos.line - lineOffset) && i < lines.length; i++) off += lines[i].length + 1;
					return document.positionAt(expressionStart + off + vPos.character);
				};

                // Adjust the range of the completion item
                if (item.range instanceof vscode.Range) { //
                    item.range = new vscode.Range(mapPos(item.range.start), mapPos(item.range.end)); //
                } else if (item.range && 'inserting' in item.range && 'replacing' in item.range) { //
                    item.range = { //
                        inserting: new vscode.Range(mapPos(item.range.inserting.start), mapPos(item.range.inserting.end)), //
                        replacing: new vscode.Range(mapPos(item.range.replacing.start), mapPos(item.range.replacing.end)) //
                    };
                }
                return item; //
            });
            
            return new vscode.CompletionList(mappedItems, completions.isIncomplete); //
        }
    },
    '.', '@', '{'
);
const propCompletionDisposable = vscode.languages.registerCompletionItemProvider(
    ['typescript', 'javascript'],
    createPropCompletionProvider(componentRegistry),
    ':',
    '-',
	' '
);
const tagCompletionDisposable = vscode.languages.registerCompletionItemProvider(
    ['typescript', 'javascript'],
    createTagCompletionProvider(componentRegistry),
	'<'
);

const definitionProvider = vscode.languages.registerDefinitionProvider(
    ['typescript', 'javascript'],
    {
        async provideDefinition(document, position, token) {
            if (!isInsideHtmlTemplate(document, position)) return undefined;

            const exprInfo = getPawaExpressionInfo(document, position);
            
            // 1. Handle expressions in @{} or reactive attributes
            if (exprInfo) {
                const { expression: expressionText, startOffset: expressionStart } = exprInfo;
                const text = document.getText();
                const insertScope: Record<string, string> = {};
                const componentMatch = [...text.substring(0, expressionStart).matchAll(/(?:export\s+)?(?:const|let|var|function)\s+([A-Z][A-Za-z0-9_]*)/g)].pop();
                
                if (componentMatch) {
                    const component = componentRegistry.getComponent(componentMatch[1]);
                    if (component) {
                        Object.entries(component.props).forEach(([name, rule]) => {
                            insertScope[name] = `() => ${mapPawaToTs(rule.type)}`;
                        });
                        if (component.insertScope) {
                            Object.entries(component.insertScope).forEach(([name, type]) => {
                                if (!insertScope[name]) insertScope[name] = mapPawaToTs(type);
                            });
                        }
                    }
                }

                const virtualUri = vscode.Uri.parse(`${PawaJsVirtualTextDocumentProvider.scheme}:/${document.fileName}.pawa.ts`);
                const lineOffset = updateVirtualDoc(document, insertScope, expressionText);
                const startPosInDoc = document.positionAt(expressionStart);
                const virtualPosition = new vscode.Position(lineOffset + (position.line - startPosInDoc.line), position.line === startPosInDoc.line ? position.character - startPosInDoc.character : position.character);

                const definitions = await vscode.commands.executeCommand<any>('vscode.executeDefinitionProvider', virtualUri, virtualPosition);
                if (!definitions) return undefined;

                const results = Array.isArray(definitions) ? definitions : [definitions];
                // Filter out definitions that point to the virtual document header (the declare lines)
                const filtered = results.filter(def => {
                    const uri = def.uri || def.targetUri;
                    return uri && uri.scheme !== PawaJsVirtualTextDocumentProvider.scheme;
                });

                return filtered.length > 0 ? (filtered as any) : undefined;
            }

            // 2. Handle component tags
            const range = document.getWordRangeAtPosition(position, /[a-zA-Z0-9-]+/);
            if (!range) return undefined;

            const word = document.getText(range);
            const component = componentRegistry.getComponent(word);
            if (component) {
                const uri = vscode.Uri.file(component.filePath);
                const targetDoc = await vscode.workspace.openTextDocument(uri);
                return new vscode.Location(uri, targetDoc.positionAt(component.definitionOffset || 0));
            }
            return undefined;
        }
    }
);

const highlightProvider = vscode.languages.registerDocumentHighlightProvider(
    ['typescript', 'javascript'],
    {
        provideDocumentHighlights(document, position) {
            if (!isInsideHtmlTemplate(document, position)) return [];

            const range = document.getWordRangeAtPosition(position, /[:@\w\.-]+/);
            if (!range) return [];

            const word = document.getText(range);
            const tagName = getActiveComponentTag(document, position);
            
            // Check if it's a directive or a known prop
            const isDirective = word.match(/^(if|for-each|else|switch|case|mount|unmount|ref|key)/);
            const component = tagName ? componentRegistry.getComponent(tagName) : null;
            
            const cleanWord = word.startsWith(':') ? word.substring(1) : word;
            const isProp = component && (component.props[cleanWord] || component.props[word]);

            if (!isDirective && !isProp && !word.match(/^(on|out|after|every)-/)) {
                return [];
            }

            const highlights: vscode.DocumentHighlight[] = [];
            const text = document.getText();
            const regex = new RegExp(`\\b${word.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'g');
            
            // Search within the current document's HTML templates
            const templateRegex = /html\s*`([\s\S]*?)`/g;
            let templateMatch;
            while ((templateMatch = templateRegex.exec(text)) !== null) {
                const templateContent = templateMatch[1];
                const templateStart = templateMatch.index + templateMatch[0].indexOf(templateContent);
                
                let match;
                while ((match = regex.exec(templateContent)) !== null) {
                    const startPos = document.positionAt(templateStart + match.index);
                    const endPos = document.positionAt(templateStart + match.index + word.length);
                    
                    // Only highlight if it's actually in an attribute position
                    const preText = templateContent.substring(0, match.index);
                    if (preText.lastIndexOf('<') > preText.lastIndexOf('>')) {
                        highlights.push(new vscode.DocumentHighlight(
                            new vscode.Range(startPos, endPos),
                            vscode.DocumentHighlightKind.Read
                        ));
                    }
                }
            }

            return highlights;
        }
    }
);

const legend = new vscode.SemanticTokensLegend(['keyword', 'variable', 'function']);

const semanticTokensProvider = vscode.languages.registerDocumentSemanticTokensProvider(
    ['typescript', 'javascript'],
    {
        provideDocumentSemanticTokens(document) {
            const builder = new vscode.SemanticTokensBuilder(legend);
            const originalText = document.getText();
            const text = originalText.replace(/\\`/g, '@@');
            const templateRegex = /html\s*`((?:[^`\\]|\\.|`[\s\S]*?`|\$\{[\s\S]*?\})*)`/g;
            let templateMatch;

            while ((templateMatch = templateRegex.exec(text)) !== null) {
                const templateStart = templateMatch.index + templateMatch[0].indexOf(templateMatch[1]);
                const templateContent = originalText.substring(templateStart, templateStart + templateMatch[1].length);

                // Find all attributes and directives
                const attrRegex = /([\w:@\.-]+)\s*=\s*["']/g;
                let attrMatch;

                while ((attrMatch = attrRegex.exec(templateContent)) !== null) {
                    const attrName = attrMatch[1];
                    const attrOffset = templateStart + attrMatch.index;
                    
                    // Determine token type
                    let typeIdx = -1;

                    if (attrName.startsWith(':')) {
                        typeIdx = 1; // variable color for reactive props
                    } else if (attrName.match(/^(if|else-if|switch|case|mount|unmount|ref|key|for-each|is-exit|for-key|--|p:c)/)) {
                        typeIdx = 0; // keyword color for directives
                    } else if (attrName.match(/^(on|out|after|every)-/)) {
                        typeIdx = 2; // function color for events
                    }

                    if (typeIdx !== -1) {
                        const pos = document.positionAt(attrOffset);
                        builder.push(
                            new vscode.Range(pos, pos.translate(0, attrName.length)),
                            legend.tokenTypes[typeIdx]
                        );
                    }
                }

                // Also highlight stand-alone directives like 'else' or 's-default'
                const standaloneRegex = /\s(else|s-default|pawa-avoid|s-pawa-avoid)\b/g;
                let standaloneMatch;
                while ((standaloneMatch = standaloneRegex.exec(templateContent)) !== null) {
                    const name = standaloneMatch[1];
                    const offset = templateStart + standaloneMatch.index + 1;
                    const pos = document.positionAt(offset);
                    builder.push(
                        new vscode.Range(pos, pos.translate(0, name.length)),
                        'keyword'
                    );
                }
            }

            return builder.build();
        }
    },
    legend
);

context.subscriptions.push(
    disposable,
    hoverProvider,
    formattingProvider,
    embeddedTsProvider,
	embeddedTsHoverProvider,
    completionProvider,
    propCompletionDisposable,
	tagCompletionDisposable,
	insertComponentCommand,
	codeActionProvider,
    highlightProvider,
    semanticTokensProvider,
    definitionProvider
);
}

// This method is called when your extension is deactivated
export function deactivate() {}
 