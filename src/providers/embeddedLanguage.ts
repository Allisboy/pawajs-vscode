// src/providers/embeddedLanguage.ts

import * as vscode from 'vscode'
import { extractComponentScope } from '../utils/scopeExtractor'
import { buildVirtualDocument } from '../utils/virtualDocumentBuilder'

const VIRTUAL_SCHEME = 'pawajs-virtual'

export class EmbeddedLanguageProvider {
    private virtualDocs = new Map<string, string>()
    private provider: vscode.TextDocumentContentProvider

    constructor(context: vscode.ExtensionContext) {
        this.provider = {
            provideTextDocumentContent: (uri) => {
                return this.virtualDocs.get(uri.path) || ''
            }
        }
        context.subscriptions.push(
            vscode.workspace.registerTextDocumentContentProvider(
                VIRTUAL_SCHEME,
                this.provider
            )
        )
    }

    // Get or create virtual document for a real document
    async getVirtualUri(
        document: vscode.TextDocument,
        position: vscode.Position
    ): Promise<vscode.Uri | null> {
        const text = document.getText()
        const offset = document.offsetAt(position)
        const scope = extractComponentScope(text, offset)

        if (!scope) return null

        const virtualContent = buildVirtualDocument(scope, text)
        const virtualPath = `/${document.fileName}.${scope.name}.ts`

        this.virtualDocs.set(virtualPath, virtualContent)

        return vscode.Uri.parse(`${VIRTUAL_SCHEME}:${virtualPath}`)
    }

    // Map position in real doc @{expr} to position in virtual doc
    mapPosition(
        document: vscode.TextDocument,
        position: vscode.Position,
        virtualContent: string
    ): vscode.Position {
        const text = document.getText()
        const offset = document.offsetAt(position)

        // Find @{ before cursor
        const before = text.substring(0, offset)
        const lastOpen = before.lastIndexOf('@{')
        if (lastOpen === -1) return new vscode.Position(0, 0)

        // Expression content after @{
        const exprContent = text.substring(lastOpen + 2, offset)

        // Find where declarations end in virtual doc
        const declEnd = virtualContent.lastIndexOf('const __expr = () => {')
        const virtualOffset = declEnd + 'const __expr = () => {\n'.length

        return new vscode.Position(
            virtualContent.substring(0, virtualOffset + exprContent.length)
                .split('\n').length - 1,
            exprContent.length
        )
    }
}