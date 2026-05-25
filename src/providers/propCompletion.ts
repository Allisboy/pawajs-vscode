import * as vscode from 'vscode';
import { ComponentRegistry } from '../componentRegistry';
import { isInsideHtmlTemplate } from "../utils"

// Detect which component tag the cursor is inside
/**
 * Converts a camelCase string to kebab-case.
 * e.g., 'onChangeValue' -> 'on-change-value'
 */
function camelToKebabCase(str: string): string {
    return str.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

export const getActiveComponentTag = (
    document: vscode.TextDocument,
    position: vscode.Position
): string | null => {
    const text = document.getText()
    const offset = document.offsetAt(position)
    
    let i = offset - 1
    let tagContent = ''
    
    // Walk backwards to find opening 
    while (i >= 0) {
        const char = text[i]
        if (char === '>') return null  // we're after a closed tag
        if (char === '<') {
            // Extract tag name
            const tagMatch = tagContent
                .trimStart()
                .match(/^([a-zA-Z][a-zA-Z0-9-]*)/) // Updated regex to be more flexible
            return tagMatch ? tagMatch[1] : null
        }
        tagContent = char + tagContent
        i--
    }
    return null // Return null if no tag is found
}

// Check if cursor is inside html`...`

export const createPropCompletionProvider = (
    registry: ComponentRegistry
): vscode.CompletionItemProvider => ({
    provideCompletionItems(document, position, token, context) {
        if (!isInsideHtmlTemplate(document, position)) return []

        const tagName = getActiveComponentTag(document, position)
        if (!tagName) return []

        const items: vscode.CompletionItem[] = []
        const lineText = document.lineAt(position).text
        const charBefore = lineText.substring(0, position.character)

        // Prop name completion — user is typing an attribute
        if (!charBefore.match(/=\s*["']?$/)) {
            // 1. PawaJS Global Directives and Attributes
            const directives = [
                { label: 'if', doc: 'Conditionally renders an element based on a boolean value.', snippet: 'if="$1"' },
                { label: 'else-if', doc: 'Conditionally renders an element based on a boolean value when the if expression is false.', snippet: 'else-if="$1"' },
                { label: 'for-each', doc: 'Iterates over an array. Use `@{item()}` to access values.', snippet: 'for-each="$1"' },
                { label: 'else', doc: 'Companion to `if` for alternative rendering.', snippet: 'else' },
                { label: 'switch', doc: 'Conditional rendering based on a variable value.', snippet: 'switch="$1"' },
                { label: 'case', doc: 'Defines a branch for a `switch` block.', snippet: 'case="$1"' },
                { label: 's-default', doc: 'The fallback branch for a `switch` block.', snippet: 's-default' },
                { label: 'key', doc: 'Uniquely identifies an element/component to optimize reactive updates.', snippet: 'key="$1"' },
                { label: 'mount', doc: 'Executes JavaScript logic when the element is mounted to the DOM.', snippet: 'mount="$1"' },
                { label: 'unmount', doc: 'Executes JavaScript logic when the element is removed from the DOM.', snippet: 'unmount="$1"' },
                { label: 'ref', doc: 'Binds the DOM element to a variable or a `useRef` hook.', snippet: 'ref="$1"' },
                { label: 'is-exit', doc: 'Delays element removal until CSS animations or transitions are finished.', snippet: 'is-exit' },
                { label: 'for-key', doc: 'Used within `for-each` to provide a unique identity to list items.', snippet: 'for-key="{{$1}}"' },
                { label: 'state-', doc: 'Declares inline reactive state on an element. e.g. `state-count="0"`', snippet: 'state-${1:count}="$2"' },
                { label: 'pawa-avoid', doc: 'Tells PawaJS to skip processing this element and its children and directives.', snippet: 'pawa-avoid' },
                { label: 'data-prevent:c', doc: 'Tells PawaJS not to render the element as a component.', snippet: 'data-prevent:c' },
                { label: '--', doc: 'Marks the element that receives forwarded props via `forwardProps`.', snippet: '--' },
                
            ];

            directives.forEach(d => {
                const item = new vscode.CompletionItem(d.snippet.startsWith(':') ? `:${d.label}` : d.label, vscode.CompletionItemKind.Keyword);
                item.detail = 'PawaJS Directive';
                item.documentation = new vscode.MarkdownString(`**PawaJS**: ${d.doc}`);
                item.insertText = new vscode.SnippetString(d.snippet);
                item.sortText = `2_${d.label}`; 
                items.push(item);
            });

            // Base prefixes for events/timers
            ['on-', 'out-', 'after-', 'every-'].forEach(prefix => {
                const item = new vscode.CompletionItem(prefix, vscode.CompletionItemKind.Event);
                item.detail = 'PawaJS Event Prefix';
                item.insertText = new vscode.SnippetString(`${prefix}$0`);
                item.sortText = `3_${prefix}`;
                items.push(item);
            });

            const component = registry.getComponent(tagName);
            if (!component) return items;

            const propRules = component.props as Record<
                string,
                {
                    type: string | string[]
                    default?: unknown
                    strict?: boolean
                }
            >;

            Object.entries(propRules).forEach(([propName, rule]) => {
                // Filter out 'children' as it's provided via HTML nested content
                if (propName === 'children') return;

                // Map PawaJS internal prop names to standard HTML attribute names for the template
                let completionName = propName;
                if (propName === 'className') completionName = 'class';
                if (propName === 'defaultValue') completionName = 'default';

                // Convert camelCase to kebab-case for PawaJS template attributes (e.g. onChange -> on-change)
                if (completionName !== 'class' && completionName !== 'default') {
                    completionName = camelToKebabCase(completionName);
                }

                const typeStr = Array.isArray(rule.type)
                    ? rule.type.join(' | ')
                    : rule.type
                
                const docParts = [`**\`${completionName}\`** (maps to \`${propName}\`) — \`${typeStr}\``]
                if (rule.default !== undefined) {
                    docParts.push(`Default: \`${rule.default}\``)
                }
                if (rule.strict) {
                    docParts.push('⚠️ **Required** (strict: true)')
                }
                const docString = new vscode.MarkdownString(docParts.join('\n\n'));

                // 1. Reactive / JS Expression Item (:prop="...")
                const reactiveItem = new vscode.CompletionItem(`:${completionName}`, vscode.CompletionItemKind.Variable);
                reactiveItem.detail = `JS Expression — ${typeStr}`;
                reactiveItem.documentation = docString;
                reactiveItem.insertText = new vscode.SnippetString(`:${completionName}="$1"`);
                reactiveItem.sortText = rule.strict ? `0_a_${completionName}` : `1_a_${completionName}`;
                items.push(reactiveItem);

                // 2. Static String Item (prop="...")
                const staticItem = new vscode.CompletionItem(completionName, vscode.CompletionItemKind.Property);
                staticItem.detail = `Static String — ${completionName}`;
                staticItem.documentation = docString;
                staticItem.insertText = new vscode.SnippetString(`${completionName}="$1"`);
                staticItem.sortText = rule.strict ? `0_b_${completionName}` : `1_b_${completionName}`;
                items.push(staticItem);

                // 3. Boolean Shorthand Item (:prop)
                if (typeStr.includes('Boolean') || typeStr.includes('any')) {
                    const boolItem = new vscode.CompletionItem(`:${completionName}`, vscode.CompletionItemKind.Keyword);
                    boolItem.label = { label: `:${completionName}`, description: '(boolean)' };
                    boolItem.detail = `Boolean Toggle`;
                    boolItem.documentation = docString;
                    boolItem.insertText = `:${completionName}`;
                    boolItem.sortText = rule.strict ? `0_c_${completionName}` : `1_c_${completionName}`;
                    items.push(boolItem);
                }
            })

            const commonProps = ['class', 'asChild']
            commonProps.forEach(prop => {
                const internalName = prop === 'class' ? 'className' : prop;
                if (!propRules[internalName]) {
                    const item = new vscode.CompletionItem(
                        prop,
                        vscode.CompletionItemKind.Property
                    )
                    item.detail = 'Common pawajs prop and attribute'
                    item.sortText = `4_${prop}`
                    items.push(item)
                }
            })
        }

        return items
    }
})

export const createTagCompletionProvider = (
    registry: ComponentRegistry
): vscode.CompletionItemProvider => ({
    provideCompletionItems(document, position) {
        if (!isInsideHtmlTemplate(document, position)) return []

        const lineText = document.lineAt(position).text
        const charBefore = lineText.substring(0, position.character)

        // Only suggest tags if we are at the start of a tag (e.g., after '<' or '<d-')
        if (!charBefore.match(/<[a-zA-Z0-9-]*$/)) {
            return [];
        }

        const items: vscode.CompletionItem[] = [];
        const currentDocumentUri = document.uri;

        // Suggest the slot prop template tag
        const templateItem = new vscode.CompletionItem('template (slot prop)', vscode.CompletionItemKind.Snippet);
        templateItem.detail = 'PawaJS Slot Prop';
        templateItem.documentation = new vscode.MarkdownString('Defines a named slot prop using content as a string:\n\n`<template prop="propName">...</template>`');
        templateItem.insertText = new vscode.SnippetString('template prop="$1">\n\t$0\n</template>');
        templateItem.sortText = '0_0_template'; // Keep it at the top
        items.push(templateItem);

        registry.getAllTags().forEach(tag => {
            const component = registry.getComponent(tag)!
            const componentName = component.name;
            const componentFilePath = component.filePath;

            // Build snippet for required props
            const requiredProps = Object.entries(component.props)
                .filter(([, rule]) => rule.strict)
                .map(([name], i) => `:${name}="$${i + 1}"`)
                .join(' ')

            const tagSnippet = requiredProps ? `${tag} ${requiredProps}>$0</${tag}>` : `${tag}>$0</${tag}>`;

            // 1. Completion item for normal registration
            const normalItem = new vscode.CompletionItem(tag, vscode.CompletionItemKind.Class);
            normalItem.label = `${tag} (PawaJS Component)`;
            normalItem.detail = `Insert tag, import & register ${componentName}`;
            normalItem.documentation = new vscode.MarkdownString(
                `Inserts the component tag, adds \`import { ${componentName} } from './path'\` and \`RegisterComponent(${componentName})\`.`
            );
            normalItem.insertText = new vscode.SnippetString(tagSnippet);
            normalItem.sortText = `0_${tag}`; // Prioritize normal registration
            normalItem.command = {
                command: 'pawajs-vscode.insertComponent',
                title: 'Insert PawaJS Component',
                arguments: [componentName, componentFilePath, currentDocumentUri, false, tag] // Pass tag name
            };
            items.push(normalItem);

            // 2. Completion item for lazy registration
            const lazyItem = new vscode.CompletionItem(tag, vscode.CompletionItemKind.Class);
            lazyItem.label = `${tag} (PawaJS Component - Lazy)`;
            lazyItem.detail = `Insert tag, import & lazy register ${componentName}`;
            lazyItem.documentation = new vscode.MarkdownString(`Inserts the component tag, adds \`import { ${componentName} } from './path'\` and \`RegisterComponent.lazy(${componentName}, () => import('./path'))\`.`);
            lazyItem.insertText = new vscode.SnippetString(tagSnippet);
            lazyItem.sortText = `1_${tag}`; // Lower priority than normal
            lazyItem.command = { command: 'pawajs-vscode.insertComponent', title: 'Insert PawaJS Component (Lazy)', arguments: [componentName, componentFilePath, currentDocumentUri, true, tag] }; // Pass tag name
            items.push(lazyItem);
        })

        return items;
    }
})