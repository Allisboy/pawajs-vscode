import * as vscode from 'vscode'
import * as path from 'path';
import * as fs from 'fs';

export interface PropRule {
    type: string | string[]
    default?: any
    strict?: boolean
}

export interface ComponentDefinition {
    name: string
    tagName: string        // d-button → D-BUTTON
    props: Record<string, PropRule>
    insertScope?: Record<string, string>
    filePath: string
    definitionOffset?: number,
    typeSafe?: string
}

export class ComponentRegistry {
    private components = new Map<string, ComponentDefinition>()
    private pathAliases: Record<string, string[]> = {}
    private baseUrl: string = '.'

    // Parse all workspace files for useValidateComponent calls
    async scanWorkspace() {
        await this.loadProjectConfig();

        const files = await vscode.workspace.findFiles(
            '**/*.{ts,js}',
            '**/node_modules/**'
        )
        for (const file of files) {
            const doc = await vscode.workspace.openTextDocument(file)
            await this.parseFile(doc)
        }
    }

    private async loadProjectConfig() {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) return;

        const rootPath = workspaceFolders[0].uri.fsPath;
        const configFiles = ['tsconfig.json', 'jsconfig.json'];

        for (const fileName of configFiles) {
            const configPath = path.join(rootPath, fileName);
            if (fs.existsSync(configPath)) {
                try {
                    const content = fs.readFileSync(configPath, 'utf8');
                    // Simple regex to strip comments from JSONC
                    const cleanJson = content.replace(/\\"|"(?:\\.|[^"\\\r\n])*?"|(?:\/\/.*|\/\*[\s\S]*?\*\/)/g, (m: string) => m[0] === '"' ? m : '');
                    const config = JSON.parse(cleanJson);
                    
                    if (config.compilerOptions) {
                        this.pathAliases = config.compilerOptions.paths || {};
                        this.baseUrl = config.compilerOptions.baseUrl || '.';
                    }
                    break;
                } catch (e) {
                    // console.error(`Failed to parse ${fileName}:`, e);
                }
            }
        }
    }

    async parseFile(document: vscode.TextDocument) {
        const text = document.getText()

        // Clear existing components from this file before re-parsing
        this.components.forEach((comp, normalizedKey) => {
            if (comp.filePath === document.uri.fsPath) {
                this.components.delete(normalizedKey);
            }
        });
        this.extractValidateComponents(text, document.uri.fsPath)
        await this.extractInferredProps(text, document.uri.fsPath)
        this.extractRegisterComponents(text, document.uri.fsPath)
    }

    private extractValidateComponents(text: string, filePath: string) {
        // Match useValidateComponent(ComponentName, { props })
        const regex = /(?:[\w$]+\.)?useValidateComponent\s*\(\s*([A-Za-z0-9_]+)\s*,\s*(\{[\s\S]*?\})\s*\)/g
        let match

        while ((match = regex.exec(text)) !== null) {
            const componentName = match[1]
            const propsObj = this.parsePropsObject(match[2])
            this.registerSingleComponent(componentName, filePath, propsObj, {}, match.index)
        }
    }
    

    private extractRegisterComponents(text: string, filePath: string) {
        // Match RegisterComponent(...) or RegisterComponent.lazy(...)
        const regex = /RegisterComponent(?:\.lazy)?\s*\(([\s\S]*?)\)/g
        let match:any;

        while ((match = regex.exec(text)) !== null) {
            const args = match[1].trim();
            const isLazy = match[0].includes('.lazy');

            if (args.startsWith('[')) {
                // Handle Array: RegisterComponent.lazy(['Tag1', 'Tag2'], ...)
                const endBracket = args.indexOf(']');
                if (endBracket !== -1) {
                    const list = args.substring(1, endBracket);
                    list.split(',').forEach((item: string) => {
                        const name = item.trim().replace(/^['"`]|['"`]$/g, '');
                        if (name) this.registerSingleComponent(name, filePath, {}, {}, match.index);
                    });
                }
            } else {
                // Handle single or comma-separated identifiers/strings
                const parts = args.split(',');
                for (const part of parts) {
                    const trimmed = part.trim();
                    // Stop if we hit a function definition (common in lazy loaders)
                    if (!trimmed || trimmed.includes('=>') || trimmed.includes('function')) break;

                    const cleanedName = trimmed.replace(/^['"`]|['"`]$/g, '');
                    this.registerSingleComponent(cleanedName, filePath, {}, {}, match.index);

                    // RegisterComponent.lazy only uses the first argument for the tag name(s)
                    if (isLazy) break;
                }
            }
        }
    }

    private async extractInferredProps(text: string, filePath: string) {
        // Match PascalCase functions/constants and their argument lists.
        // Examples: const MyComp = ({ prop }) => ... or function MyComp(props) { ... }
        const compRegex = /(?:export\s+)?(?:const|let|var|function)\s+([A-Z][A-Za-z0-9_]*)\s*(?:[:\w\s]*?=\s*)?(?:async\s*)?\(((?:[^()]+|\([^()]*\))*)\)\s*(?::\s*[A-Za-z0-9_<>\[\]\s]+)?\s*(?:=>|{)/g;
        let match;

        while ((match = compRegex.exec(text)) !== null) {
            const componentName = match[1];
            const rawArgs = match[2].trim();
            
            // Heuristic: check if this function body likely contains a PawaJS html template.
            // We search up to 10,000 characters ahead to accommodate components with extensive setup logic.
            const searchRange = text.substring(match.index, Math.min(match.index + 10000, text.length));
            if (!/html\s*`/.test(searchRange)) continue;

            let props: Record<string, PropRule> = {};
            const insertScope: Record<string, string> = {};

            let destructuringPart = rawArgs;
            let typeAnnotationPart: string | null = null;
            let typeScriptAnnotation: string=''
            // Try to find the type annotation part at the end of rawArgs
            // This handles both `({a}: MyProps)` and `({a}: {b: string})`
            const typeAnnotationRegex = /:\s*([A-Z][A-Za-z0-9_]*|\{[\s\S]*?\})\s*$/;
            const typeAnnotationMatch = rawArgs.match(typeAnnotationRegex);

            if (typeAnnotationMatch) {
                typeAnnotationPart = typeAnnotationMatch[1].trim();
                typeScriptAnnotation=typeAnnotationPart
                destructuringPart = rawArgs.substring(0, typeAnnotationMatch.index).trim();
            }

            // Extract prop names from destructuringPart (e.g., `{ user }`)
            if (destructuringPart.startsWith('{')) {
                let braceCount = 0;
                let closingIndex = -1;
                for (let i = 0; i < destructuringPart.length; i++) {
                    if (destructuringPart[i] === '{') braceCount++;
                    else if (destructuringPart[i] === '}') {
                        braceCount--;
                        if (braceCount === 0) {
                            closingIndex = i;
                            break;
                        }
                    }
                }

                const destructuringBody = closingIndex !== -1
                    ? destructuringPart.substring(1, closingIndex)
                    : destructuringPart.replace(/^\{|\}$/g, "");

                const propPairs = this.parseObjectLiteralPairs(`{${destructuringBody}}`);
                propPairs.forEach(({ key }) => {
                    if (key && !key.startsWith('...') && !key.startsWith('//')) {
                        props[key] = { type: 'any' };
                    }
                });
            }

            // Extract useInsert scope: handles literals, variables, and function returns
            const insertMatch = searchRange.match(/(?:[\w$]+\.)?useInsert\s*\(\s*([\s\S]*?)\s*\)/);
            if (insertMatch) {
                let content = insertMatch[1].trim();

                // Handle arrow function or function return: useInsert(() => ({ a }))
                if (content.includes('=>') || content.startsWith('function')) {
                    const returnMatch = content.match(/(?:=>|return)\s*\(?\s*(\{[\s\S]*?\})\s*\)?/);
                    if (returnMatch) content = returnMatch[1];
                }

                // Handle variable reference: useInsert(myScope)
                if (!content.startsWith('{') && /^[a-zA-Z_$][\w$]*$/.test(content)) {
                    const defRegex = new RegExp(`(?:const|let|var)\\s+${content}\\s*(?::\\s*[A-Z][\\w\\s<>\\[\\]]*)?\\s*=\\s*(\\{[\\s\\S]*?\\})`, 'm');
                    const defMatch = text.match(defRegex);
                    if (defMatch) content = defMatch[1];
                }

                // Parse keys from the determined object literal
                if (content.startsWith('{')) {
                    const pairs = this.parseObjectLiteralPairs(content);
                    pairs.forEach(({ key: insertName, value: sourceName }) => {
                        if (!insertName || insertName.startsWith('...') || insertName.startsWith('//')) return;

                        if (insertName) {
                            // Try to infer type from props first
                            // In PawaJS templates, reactive props are accessed as getters
                            if (props[sourceName]) {
                                const baseType = Array.isArray(props[sourceName].type) 
                                    ? (props[sourceName].type as string[]).join(' | ') 
                                    : (props[sourceName].type as string);
                                insertScope[insertName] = `() => ${baseType}`;
                            } else {
                                // Extract root variable name for type lookup (e.g. "count.value" -> "count")
                                const rootVar = sourceName.split(/[.[]/)[0].trim();
                                insertScope[insertName] = this.findVariableType(text, rootVar);
                            }
                        }
                    });
                }
            }

            // Now process the type annotation part
            if (typeAnnotationPart) {
                let typeProps: Record<string, PropRule> = {};
                if (typeAnnotationPart.startsWith('{')) { // Inline object type
                    typeProps = this.extractPropsFromInlineObjectType(typeAnnotationPart);
                } else { // External type annotation name
                    typeProps = await this.extractPropsFromTypeDefinition(text, typeAnnotationPart, filePath);
                }
                props = typeProps; // Trust the type definition as the source of truth for valid props
            }

            // Register the component regardless of whether it has props.
            this.registerSingleComponent(componentName, filePath, props, insertScope, match.index,typeScriptAnnotation);
        }
    }

    private parseObjectLiteralPairs(content: string): { key: string, value: string }[] {
        const pairs: { key: string, value: string }[] = [];
        const body = content.trim().replace(/^\{|\}$/g, '');
        let braceDepth = 0;
        let bracketDepth = 0;
        let inString: string | null = null;
        let current = '';

        for (let i = 0; i < body.length; i++) {
            const char = body[i];
            
            if (inString) {
                if (char === inString && body[i - 1] !== '\\') inString = null;
            } else {
                if (char === "'" || char === '"' || char === '`') inString = char;
                else if (char === '{') braceDepth++;
                else if (char === '}') braceDepth--;
                else if (char === '[') bracketDepth++;
                else if (char === ']') bracketDepth--;
            }

            if (char === ',' && braceDepth === 0 && bracketDepth === 0 && !inString) {
                if (current.trim()) pairs.push(this.parseSinglePair(current.trim()));
                current = '';
            } else {
                current += char;
            }
        }
        if (current.trim()) pairs.push(this.parseSinglePair(current.trim()));
        return pairs;
    }

    private parseSinglePair(pair: string): { key: string, value: string } {
        const colonIdx = pair.indexOf(':');
        if (colonIdx !== -1) {
            return {
                key: pair.substring(0, colonIdx).trim(),
                value: pair.substring(colonIdx + 1).trim()
            };
        }
        const key = pair.split('=')[0].trim();
        return { key, value: key };
    }

    private componentNameToTag(name: string): string {
        // Daccordion → d-accordion
        // DaccordionItem → d-accordion-item
        // DButton → d-button
        return name
            .replace(/([A-Z])/g, (match, letter, offset) => {
                return offset === 0 ? letter.toLowerCase() : '-' + letter.toLowerCase()
            })
    }

    private extractPropsFromInlineObjectType(objectTypeString: string): Record<string, PropRule> {
        // Remove outer braces
        const typeBody = objectTypeString.substring(1, objectTypeString.length - 1).trim();
        return this.parseTypeBody(typeBody);
    }

    private async extractPropsFromTypeDefinition(fileContent: string, typeName: string, filePath: string, visited: Set<string> = new Set()): Promise<Record<string, PropRule>> {
        const visitKey = `${filePath}:${typeName}`;
        if (visited.has(visitKey)) return {};
        visited.add(visitKey);

        // 1. Try to find the definition in the current file
        const typeDefRegex = new RegExp(`(?:interface|type)\\s+${typeName}\\s*=?\\s*\\{([\\s\\S]*?)\\}`, 'g');
        const typeDefMatch = typeDefRegex.exec(fileContent);

        if (typeDefMatch) {
            return this.parseTypeBody(typeDefMatch[1]);
        }

        // 2. If not found locally, check if it's imported from another file
        const importRegex = new RegExp(`import\\s+(?:type\\s+)?\\{[^}]*?\\b${typeName}\\b[^}]*?\\}\\s*from\\s*['"]([^'"]+)['"]`, 'g');
        const importMatch = importRegex.exec(fileContent);

        if (importMatch) {
            const relativePath = importMatch[1];
            let resolvedBase: string | null = null;
            
            // Try to resolve via aliases first
            for (const [alias, targets] of Object.entries(this.pathAliases)) {
                const aliasKey = alias.replace(/\*$/, '');
                if (relativePath.startsWith(aliasKey)) {
                    const subPath = relativePath.substring(aliasKey.length);
                    const target = targets[0].replace(/\*$/, '');
                    const workspaceRoot = vscode.workspace.workspaceFolders?.[0].uri.fsPath || '';
                    resolvedBase = path.resolve(workspaceRoot, this.baseUrl, target, subPath);
                    break;
                }
            }

            if (!resolvedBase) {
                const dir = path.dirname(filePath);
                resolvedBase = path.resolve(dir, relativePath);
            }
            
            // Try common extensions
            const extensions = ['.ts', '.tsx', '.d.ts', '.js'];
            for (const ext of extensions) {
                const fullPath = resolvedBase + ext;
                if (fs.existsSync(fullPath)) {
                    try {
                        const content = fs.readFileSync(fullPath, 'utf8');
                        return await this.extractPropsFromTypeDefinition(content, typeName, fullPath, visited);
                    } catch (e) {
                        continue;
                    }
                }
            }
        }

        return {};
    }

    private parseTypeBody(typeBody: string): Record<string, PropRule> {
        const props: Record<string, PropRule> = {};
        // Regex to find properties: propName?: Type (supports ;, , or newline separators)
        const propRegex = /(\w+)\s*(\?)?:\s*([^;,\n]+)/g;
        let propMatch;

        while ((propMatch = propRegex.exec(typeBody)) !== null) {
            const propName = propMatch[1];
            const isOptional = !!propMatch[2];
            const rawType = propMatch[3].trim();

            let parsedType: string | string[] = 'any';
            let effectiveRawType = rawType;
            let isFunction=false
            // If it's a function type, extract the return type
            const functionReturnTypeMatch = rawType.match(/^\s*\(\s*\)\s*=>\s*([\s\S]+)$/);
            // pawajs props are getters
            if (rawType.replace(/\s/g, '').includes('()=>')) {
                isFunction=true
            }
            if (functionReturnTypeMatch) {
                isFunction=true
                effectiveRawType = functionReturnTypeMatch[1].trim();
            }

            // Handle union types first
            if (effectiveRawType.includes('|')) {
                const unionTypes = effectiveRawType.split('|').map(t => t.trim()).filter(Boolean);
                const mappedUnion = unionTypes
                    .map(t => {
                        if (t === 'string') return 'String';
                        if (t === 'number') return 'Number';
                        if (t === 'boolean') return 'Boolean';
                        if (t.includes('[]') || t.startsWith('Array<')) return 'Array';
                        if (t === 'object' || t.startsWith('{')) return 'Object';
                        if (t === 'undefined' || t === 'null') return null; // Filter out explicit undefined/null from type list
                        return t; // Keep other types as is for now
                    })
                    .filter((t): t is string => t !== null);

                if (mappedUnion.length > 0) {
                    parsedType = mappedUnion.length === 1 ? mappedUnion[0] : mappedUnion;
                } else {
                    parsedType = 'any';
                }
            }
            // Handle single types
            else if (effectiveRawType === 'string') parsedType = 'String';
            else if (effectiveRawType === 'number') parsedType = 'Number';
            else if (effectiveRawType === 'boolean') parsedType = 'Boolean';
            else if (effectiveRawType.includes('[]') || effectiveRawType.startsWith('Array<')) parsedType = 'Array';
            else if (effectiveRawType === 'object' || effectiveRawType.startsWith('{')) parsedType = 'Object';
            else if (effectiveRawType === 'undefined' || effectiveRawType === 'null') parsedType = 'any'; // If only undefined/null, treat as any
            else {
                parsedType = effectiveRawType; // Keep other types as is
            }
            if (isFunction) {
                props[propName] = {
                    type: parsedType,
                    strict: !isOptional // Optional properties are not strict
                };
            }
        }
        return props;
    }

    public getProjectConfig() {
        return { pathAliases: this.pathAliases, baseUrl: this.baseUrl };
    }

    private findVariableType(fileContent: string, variableName: string): string {
        // 0. Check if the variableName itself is a literal value (common when passing direct values to useInsert)
        const trimmed = variableName.trim();
        if (/^['"`]/.test(trimmed)) return 'String';
        if (/^(?:true|false)\b/.test(trimmed)) return 'Boolean';
        if (/^[0-9]+(?:\.[0-9]+)?/.test(trimmed)) return 'Number';
        if (trimmed === 'null') return 'any';
        if (trimmed.startsWith('{')) return 'Object';
        if (trimmed.startsWith('[')) return 'Array';

        // 1. Detect $state generics: const count = $state<number>(0)
        // const stateRegex = new RegExp(`const\\s+${variableName}\\s*=\\s*\\$state(?:<([^>]+)>)?\\s*\\(`, 'm');
        // const stateMatch = stateRegex.exec(fileContent);
        // if (stateMatch && stateMatch[1]) {
        //     return stateMatch[1].trim();
        // }

        // // 2. Detect local function: const handleClick = () => ...
        // const funcRegex = new RegExp(`(?:const|let|var|function)\\s+${variableName}\\s*(?:[:\w\s]*?=)?\\s*(?:async\\s*)?\\(`, 'm');
        // if (funcRegex.test(fileContent)) {
        //     return 'Function';
        // }

        // // 3. General declaration match: const x: Type = value;
        // const declarationRegex = new RegExp(`(?:const|let|var)\\s+${variableName}\\s*(?::\\s*([^=;\\n]+))?\\s*=\\s*([^;\\n]+)`, 'm');
        // const match = declarationRegex.exec(fileContent);
        // if (!match) {
        //     return 'any';
        // }

        // if (match[1]) return match[1].trim();

        let value = '';

        // If it's a $state call without generic, try to infer from the first argument
        if (value.startsWith('$state(')) {
            const innerValue = value.substring(7, value.lastIndexOf(')')).split(',')[0].trim();
            value = innerValue;
        }

        if (value.includes('=>') || value.startsWith('function')) return 'Function';
        if (value.startsWith('{')) return 'Object';
        if (value.startsWith('[')) return 'Array';
        if (/^['"`]/.test(value)) return 'String';
        if (/^(?:true|false)\b/.test(value)) return 'Boolean';
        if (/^[0-9]+(?:\.[0-9]+)?/.test(value)) return 'Number';

        return 'any';
    }

    private registerSingleComponent(name: string, filePath: string, props: Record<string, PropRule> = {}, insertScope: Record<string, string> = {}, definitionOffset?: number,typeSafe?: string) {
        const kebabTag = this.componentNameToTag(name);
        const normalizedKey = this.normalizeTagName(kebabTag);
        const existing = this.components.get(normalizedKey);

        if (existing) {
            const mergedProps = { ...existing.props };
            for (const [key, newRule] of Object.entries(props)) {
                const existingRule = mergedProps[key];
                // Merge rules: use existing if more specific, otherwise use newRule
                if (!existingRule || (existingRule.type === 'any' && newRule.type !== 'any')) {
                    mergedProps[key] = newRule;
                } else if (existingRule && newRule) {
                    // If both exist, merge properties, prioritizing existing for type/default/strict
                    mergedProps[key] = {
                        type: existingRule.type !== 'any' ? existingRule.type : newRule.type,
                        default: existingRule.default !== undefined ? existingRule.default : newRule.default,
                        strict: existingRule.strict !== undefined ? existingRule.strict : newRule.strict
                    };
                }
            }

            const mergedInsertScope = { ...(existing.insertScope || {}), ...insertScope };

            // Merge props. Metadata from useValidateComponent (which provides non-empty props)
            // will augment or overwrite registration-only entries.
            const hasNewProps = Object.keys(props).length > 0;
            const hasNewInsert = Object.keys(insertScope).length > 0;
            this.components.set(normalizedKey, {
                ...existing,
                props: mergedProps,
                insertScope: mergedInsertScope,
                filePath: hasNewProps || hasNewInsert ? filePath : existing.filePath,
                definitionOffset: definitionOffset ?? existing.definitionOffset,
                typeSafe:typeSafe ?? existing.typeSafe
            });
        } else {
            this.components.set(normalizedKey, {
                name,
                tagName:kebabTag,
                props,
                insertScope,
                filePath,
                definitionOffset,
                typeSafe
            });
        }
    }
       private normalizeTagName(name: string): string {
        return name.toLowerCase().replace(/-/g, '');
    }
    private parsePropsObject(str: string): Record<string, PropRule> {
        const props: Record<string, PropRule> = {}

        // Match propName: { type: String/Number/Boolean/Array, default: ..., strict: true }
        const propRegex = /(['"]?\w+['"]?)\s*:\s*\{([^}]+)\}/g
        let match

        while ((match = propRegex.exec(str)) !== null) {
            const propName = match[1].replace(/['"]/g, '')
            const propBody = match[2]

            // Support both single types (String) and array types ([String, Array])
            const typeMatch = propBody.match(/type\s*:\s*(\[[^\]]+\]|[^,}\n]+)/)
            const defaultMatch = propBody.match(/default\s*:\s*([^,}]+)/)
            const strictMatch = propBody.match(/strict\s*:\s*(true|false)/)

            let parsedType: string | string[] = 'any';
            if (typeMatch) {
                const rawType = typeMatch[1].trim();
                if (rawType.startsWith('[') && rawType.endsWith(']')) {
                    parsedType = rawType.slice(1, -1).split(',').map(t => t.trim());
                } else {
                    parsedType = rawType;
                }
            }

            props[propName] = {
                type: parsedType,
                default: defaultMatch ? defaultMatch[1].trim() : undefined,
                strict: strictMatch ? strictMatch[1] === 'true' : false
            }
        }

        return props
    }

    getComponent(tagName: string): ComponentDefinition | undefined {
        return this.components.get(this.normalizeTagName(tagName));
    }

    getAllTags(): string[] {
        return Array.from(this.components.values()).map(c => c.tagName)
    }

    // Watch for file changes and update registry
    watchFiles(context: vscode.ExtensionContext) {
        const watcher = vscode.workspace.createFileSystemWatcher('**/*.{ts,js}')

        watcher.onDidChange(uri => {
            vscode.workspace.openTextDocument(uri).then(doc => this.parseFile(doc))
        })
        watcher.onDidCreate(uri => {
            vscode.workspace.openTextDocument(uri).then(doc => this.parseFile(doc))
        })
        watcher.onDidDelete(uri => {
            // Remove components from deleted file
            this.components.forEach((comp, tag) => {
                if (comp.filePath === uri.fsPath) {
                    this.components.delete(tag)
                }
            })
        })

        context.subscriptions.push(watcher)
    }
}