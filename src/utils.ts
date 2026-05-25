import * as vscode from 'vscode'

export const isInsideHtmlTemplate = (
    document: vscode.TextDocument,
    position: vscode.Position
): boolean => {
    // Sanitize escaped backticks to prevent depth scanner from failing
    const text = document.getText().replace(/\\`/g, '@@')
    const offset = document.offsetAt(position)
    let i = 0
    
    while (i < offset) {
        // Look for html` or html `
        if (text.substring(i, i + 5) === 'html`') { // html`
            i += 5
            let depth = 1
            while (i < text.length && depth > 0) {
                if (text[i] === '`') depth--
                else if (text[i] === '$' && text[i + 1] === '{') depth++
                if (depth > 0 && i >= offset) return true
                i++
            }
        } else if (text.substring(i, i + 6) === 'html `') { // html ` (with space)
            i += 6
            let depth = 1
            while (i < text.length && depth > 0) {
                if (text[i] === '`') depth--
                else if (text[i] === '$' && text[i + 1] === '{') depth++
                if (depth > 0 && i >= offset) return true
                i++
            }
        }
        i++
    }
    return false
}

export interface PawaExpressionInfo {
    expression: string;
    startOffset: number;
    endOffset: number;
}

/**
 * Detects if the cursor is inside a PawaJS expression (either @{} or a directive attribute)
 * and returns the expression content and range.
 */
export const getPawaExpressionInfo = (
    document: vscode.TextDocument,
    position: vscode.Position
): PawaExpressionInfo | undefined => {
    const originalText = document.getText();
    const text = originalText.replace(/\\`/g, '@@');
    const offset = document.offsetAt(position);
    const before = text.substring(0, offset);
    const after = text.substring(offset);

    // 1. Check for @{...} block
    const lastAtOpen = before.lastIndexOf('@{');
    const lastAtClose = before.lastIndexOf('}');
    if (lastAtOpen > lastAtClose) {
        const closeBraceIndex = after.indexOf('}');
        const start = lastAtOpen + 2;
        const end = closeBraceIndex === -1 ? offset + after.split(/[`\n]/)[0].length : offset + closeBraceIndex;
        return {
            expression: originalText.substring(start, end),
            startOffset: start,
            endOffset: end
        };
    }

    // 2. Check for PawaJS Attributes: :prop="...", if="...", on-click="..."
    // Matches an attribute name followed by =" or =' and non-quote characters until cursor
    const attrMatch = before.match(/(?:\s|^)([:\w\.-]+)\s*=\s*(["'])([^"']*)$/);
    if (attrMatch) {
        const attrName = attrMatch[1];
        const quote = attrMatch[2];
        
        const isPawaAttr = attrName.startsWith(':') || 
                           attrName.startsWith('on-') || 
                           attrName.startsWith('out-') ||
                           attrName.startsWith('state-') || // Added to detect state- attributes
                           ['if', 'else-if', 'for-each', 'switch', 'case', 'mount', 'unmount', 'ref'].includes(attrName);

        if (isPawaAttr) {
            const endQuoteIndex = after.indexOf(quote);
            const start = offset - attrMatch[3].length;
            const end = endQuoteIndex === -1 ? offset + after.split(/[>\n]/)[0].length : offset + endQuoteIndex;
            return {
                expression: originalText.substring(start, end),
                startOffset: start,
                endOffset: end
            };
        }
    }

    return undefined;
};
