// src/providers/embeddedCompletion.ts
import * as vscode from 'vscode'
import { EmbeddedLanguageProvider } from './embeddedLanguage'
// import { isInsideExpression } from '../utils'
export const createEmbeddedCompletionProvider = (
    embeddedProvider: EmbeddedLanguageProvider
): vscode.CompletionItemProvider => ({
    async provideCompletionItems(document, position, token) {
        if (!isInsideExpression(document, position)) return []

        const virtualUri = await embeddedProvider.getVirtualUri(document, position)
        if (!virtualUri) return []

        // Open virtual document
        const virtualDoc = await vscode.workspace.openTextDocument(virtualUri)
        const virtualContent = virtualDoc.getText()

        // Map real position to virtual position
        const virtualPos = embeddedProvider.mapPosition(
            document, position, virtualContent
        )

        // Delegate to VS Code's built-in TS completion
        const completions = await vscode.commands.executeCommand<vscode.CompletionList>(
            'vscode.executeCompletionItemProvider',
            virtualUri,
            virtualPos
        )

        return completions?.items || []
    }
})

// Check if cursor is inside @{...} or :prop="..." or directive="..."
const isInsideExpression = (
    document: vscode.TextDocument,
    position: vscode.Position
): boolean => {
    const text = document.getText()
    const offset = document.offsetAt(position)
    const before = text.substring(0, offset)

    // Inside @{...}
    const atOpen = before.lastIndexOf('@{')
    const atClose = before.lastIndexOf('}')
    if (atOpen > atClose) return true

    // Inside :prop="..."
    const propMatch = before.match(/:[a-zA-Z][a-zA-Z0-9-]*="[^"]*$/)
    if (propMatch) return true

    // Inside directive="..."
    const directiveMatch = before.match(
        /\b(?:if|else-if|switch|case|key|mount|unmount|for-each|ref)="[^"]*$/
    )
    if (directiveMatch) return true

    // Inside on-event="..."
    const eventMatch = before.match(/(?:on|out)-[\w.]+="[^"]*$/)
    if (eventMatch) return true

    return false
}