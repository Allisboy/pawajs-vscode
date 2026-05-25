import * as vscode from 'vscode';
import { ComponentRegistry } from '../componentRegistry';

/**
 * Converts a kebab-case string to camelCase.
 */
function kebabToCamelCase(kebab: string): string {
    return kebab.replace(/-([a-z])/g, (g) => g[1].toUpperCase());
}

/**
 * Infers the PawaJS type of a literal string value found in a template.
 */
function getLiteralType(val: string): string | null {
    const trimmed = val.trim();
    if (!trimmed) return null;

    // Check for string literals first
    if ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`"))) return 'String';

    if (trimmed === 'true' || trimmed === 'false') return 'Boolean';
    if (trimmed === 'null' || trimmed === 'undefined') return 'any';
    if (!isNaN(Number(trimmed)) && !trimmed.startsWith('0x') && !trimmed.startsWith('0b')) return 'Number';
    if (trimmed.startsWith('[')) return 'Array';
    if (trimmed.startsWith('{')) return 'Object';
    if (trimmed.startsWith('function')) return 'Function';
    return null;
}

/**
 * Helper to find the matching closing tag for a component, handling nested tags of the same type.
 */
function findMatchingClosingTag(text: string, tagName: string, startIndex: number): number {
    const openTagPattern = new RegExp(`<${tagName}(\\s|/|>)`, 'g');
    const closeTag = `</${tagName}>`;
    let depth = 1;
    let pos = startIndex;

    while (depth > 0) {
        openTagPattern.lastIndex = pos;
        const nextOpen = openTagPattern.exec(text);
        const nextClose = text.indexOf(closeTag, pos);

        if (nextClose === -1) return -1;

        if (nextOpen && nextOpen.index < nextClose) {
            depth++;
            pos = nextOpen.index + nextOpen[0].length;
        } else {
            depth--;
            pos = nextClose + closeTag.length;
            if (depth === 0) return nextClose;
        }
    }
    return -1;
}

/**
 * Creates a function that validates component props within PawaJS html template literals.
 * It checks for missing required props, duplicate props, and warns when non-string props 
 * are passed without reactive binding.
 */
export function createPropValidationProvider(registry: ComponentRegistry) {
    return (document: vscode.TextDocument): vscode.Diagnostic[] => {
        const diagnostics: vscode.Diagnostic[] = [];
        
        // Only process TS/JS files
        if (document.languageId !== 'typescript' && document.languageId !== 'javascript') {
            return diagnostics;
        }

        const originalText = document.getText();
        // Replace escaped backticks with placeholders to avoid breaking template regex boundaries
        // while keeping string length identical to preserve offsets.
        const text = originalText.replace(/\\`/g, '@@');
        // Regex to match html`...` template literals, correctly handling nested backticks within interpolations
        const htmlTemplateRegex = /html\s*`((?:[^`\\]|\\.|`[\s\S]*?`|\$\{[\s\S]*?\})*)`/g;
        let match;

        while ((match = htmlTemplateRegex.exec(text)) !== null) {
            const templateStartOffset = match.index + match[0].indexOf(match[1]);
            const templateContent = originalText.substring(templateStartOffset, templateStartOffset + match[1].length);

            // Match component tags: <d-button ... >
            const tagRegex = /<([a-zA-Z0-9-]+)((?:[^'">]|"[^"]*"|'[^']*')*?)(\/?>)/g;
            let tagMatch;
            
            while ((tagMatch = tagRegex.exec(templateContent)) !== null) {
                const tagName = tagMatch[1];
                const attributesText = tagMatch[2];
                const component = registry.getComponent(tagName);

                if (component) {
                    const foundProps = new Set<string>();
                    // Extract attributes (including reactive : and modifiers @)
                    const attrRegex = /(?::|@)?([a-zA-Z0-9-.]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
                    let attrMatch;
                    while ((attrMatch = attrRegex.exec(attributesText)) !== null) {
                        let attrName
                        const rawAttrName = attrMatch[1];
                        const isReactive = attrMatch[0].startsWith(':');
                        let attrValue = attrMatch[2] !== undefined ? attrMatch[2] : attrMatch[3];
                        attrName = rawAttrName
                        // Map kebab-case reactive props to camelCase prop definitions
                        let mappedAttrName = rawAttrName.split('.')[0];
                        const propsAllowedCases=(stringy:string):boolean=>{
                            return isReactive && /^(on|out|after|every)-/.test(stringy)
                        }
                        if (mappedAttrName.includes('-') && propsAllowedCases(mappedAttrName)) {
                            mappedAttrName = kebabToCamelCase(mappedAttrName);
                        }else if (mappedAttrName.includes('-') && !/^(on|out|after|every)-/.test(mappedAttrName)) {
                            mappedAttrName=kebabToCamelCase(mappedAttrName)
                        }
                        
                        if (mappedAttrName === 'class') mappedAttrName = 'className';
                        if (mappedAttrName === 'default') mappedAttrName = 'defaultValue';

                        const duplicationKey = mappedAttrName;

                        // Check for duplicate props
                        if (foundProps.has(duplicationKey.toLocaleLowerCase())) {
                            const attrOffset = tagMatch.index + 1 + tagName.length + attrMatch.index;
                            const start = document.positionAt(templateStartOffset + attrOffset);
                            const end = document.positionAt(templateStartOffset + attrOffset + attrMatch[0].length);
                            
                            diagnostics.push(new vscode.Diagnostic(
                                new vscode.Range(start, end),
                                `Duplicate prop/directive '${duplicationKey}' found on component <${tagName}>.`,
                                vscode.DiagnosticSeverity.Error
                            ));
                        }
                        
                        foundProps.add(duplicationKey.toLocaleLowerCase());

                        const rule = component.props[mappedAttrName];
                        if (rule) {
                            const expectedTypes = Array.isArray(rule.type) ? rule.type : [rule.type];
                            const typeStr = expectedTypes.join(' | ');

                            if (attrValue !== undefined) {
                                const literalType = getLiteralType(attrValue);
                                const isConstant = !isReactive || (isReactive && literalType !== null);

                                if (isConstant) {
                                    // Extract the raw value for comparison (e.g., :prop="'name'" -> name)
                                    const cleanAttrValue = isReactive ? attrValue.trim().replace(/^['"`]|['"`]$/g, '') : attrValue;
                                    
                                    const isMatch = expectedTypes.some(t => {
                                        const cleanT = t.trim().replace(/^['"`]|['"`]$/g, '');
                                        const isEnumLiteral = /^['"`]/.test(t) || (!isNaN(Number(t)) && t !== 'Number');

                                        // If the expected type is a literal (Enum), check the actual value
                                        if (isEnumLiteral) {
                                            return cleanT === cleanAttrValue;
                                        }
                                        
                                        // Otherwise, check general type compatibility
                                        return (literalType && t.toLowerCase() === literalType.toLowerCase()) || 
                                               t.toLowerCase() === 'any' ||
                                               (!isReactive && t === 'String');
                                    });

                                    if (!isMatch) {
                                        const attrOffset = tagMatch.index + 1 + tagName.length + attrMatch.index;
                                        const start = document.positionAt(templateStartOffset + attrOffset);
                                        const end = document.positionAt(templateStartOffset + attrOffset + rawAttrName.length + (isReactive ? 1 : 0));

                                        diagnostics.push(new vscode.Diagnostic(
                                            new vscode.Range(start, end),
                                            `Value mismatch: Prop '${rawAttrName}' expects ${typeStr} but received '${cleanAttrValue}'.`,
                                            vscode.DiagnosticSeverity.Error
                                        ));
                                    }
                                }
                            }
                            
                            // Basic type checking: If PawaJS expects a non-string type, it usually needs a ':'
                            if (!isReactive && (typeStr.includes('Boolean') || typeStr.includes('Number') || typeStr.includes('Array') || typeStr.includes('Object'))) {
                                const attrOffsetInTemplate = tagMatch.index + 1 + tagName.length + attrMatch.index;
                                const start = document.positionAt(templateStartOffset + attrOffsetInTemplate);
                                const end = document.positionAt(templateStartOffset + attrOffsetInTemplate + attrMatch[0].length);

                                diagnostics.push(new vscode.Diagnostic(
                                    new vscode.Range(start, end),
                                    `Prop '${attrName}' expects a ${typeStr}. Use ':' for reactive expressions (e.g., :${attrName}="...")`,
                                    vscode.DiagnosticSeverity.Warning
                                ));
                            }
                        }
                    }

                    // Scan inner content for <template prop="..."> slots
                    if (tagMatch[3] !== '/>') {
                        const innerStart = tagMatch.index + tagMatch[0].length;
                        const closingTagIndex = findMatchingClosingTag(templateContent, tagName, innerStart);

                        if (closingTagIndex !== -1) {
                            const innerHTML = templateContent.substring(innerStart, closingTagIndex);
                            const templatePropRegex = /<template\s+[^>]*prop="([^"]+)"[^>]*>/g;
                            let tpMatch;

                            while ((tpMatch = templatePropRegex.exec(innerHTML)) !== null) {
                                const propName = tpMatch[1];
                                const duplicationKey = propName === 'class' ? 'className' : (propName === 'default' ? 'defaultValue' : propName);
                                
                                // Check for nesting status
                                const beforeTemplate = innerHTML.substring(0, tpMatch.index);
                                const tagStack: string[] = [];
                                const tagFinder = /<(\/?[a-zA-Z0-9-]+)(?![^>]*\/>)[^>]*>/g;
                                let tMatch;
                                while ((tMatch = tagFinder.exec(beforeTemplate)) !== null) {
                                    const tag = tMatch[1];
                                    if (tag.startsWith('/')) {
                                        tagStack.pop();
                                    } else {
                                        tagStack.push(tag);
                                    }
                                }

                                if (tagStack.length > 0) {
                                    const immediateParent = tagStack[tagStack.length - 1];
                                    // If nested inside another component, ignore it (it belongs to that component's pass)
                                    if (registry.getComponent(immediateParent)) {
                                        continue;
                                    }

                                    // Nested inside a non-component element (like a div)
                                    const errorOffset = templateStartOffset + innerStart + tpMatch.index;
                                    const start = document.positionAt(errorOffset);
                                    const end = document.positionAt(errorOffset + tpMatch[0].length);
                                    
                                    diagnostics.push(new vscode.Diagnostic(
                                        new vscode.Range(start, end),
                                        `PawaJS: <template prop="${propName}"> must be a direct child of <${tagName}>.`,
                                        vscode.DiagnosticSeverity.Error
                                    ));
                                } else {
                                    // Direct child of the component currently being validated
                                    foundProps.add(duplicationKey.toLowerCase());
                                }
                            }
                        }
                    }

                    // Validate strict (required) props
                    for (const [propName, rule] of Object.entries(component.props)) {
                        if (rule.strict && !foundProps.has(propName.toLocaleLowerCase()) && propName !== 'children') {
                            const start = document.positionAt(templateStartOffset + tagMatch.index);
                            const end = document.positionAt(templateStartOffset + tagMatch.index + tagName.length + 1);
                            diagnostics.push(new vscode.Diagnostic(
                                new vscode.Range(start, end),
                                `Component <${tagName}> is missing required prop: '${propName}'`,
                                vscode.DiagnosticSeverity.Error
                            ));
                        }
                    }
                }
            }
        }
        
        return diagnostics;
    };
}