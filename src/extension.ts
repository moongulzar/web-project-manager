import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { minify as minifyHTML } from 'html-minifier-terser';
import CleanCSS from 'clean-css';
import { minify as minifyJS } from 'terser';

const DEPENDENCY_EXT = ['.png','.jpg','.jpeg','.gif','.svg','.webp','.ico','.woff','.woff2','.ttf','.otf','.avif','.webm','.mp4','.json','.webmanifest'];
const REFERENCE_REGEX = /url\(['"]?([^'"\)]+)['"]?\)|src=['"]([^'"]+)['"]|href=['"]([^'"]+\.(css|js))['"]|<link[^>]+href=['"]([^'"]+)['"]|<script[^>]+src=['"]([^'"]+)['"]|<img[^>]+src=['"]([^'"]+)['"]/gi;

export function activate(context: vscode.ExtensionContext) {
  const disposable = vscode.commands.registerCommand('webProjectManager.export', async () => {
    const workspace = vscode.workspace.workspaceFolders?.[0];
    if (!workspace) return vscode.window.showErrorMessage("Open a project folder first!");

    const root = workspace.uri.fsPath;
    const allFiles = getAllFiles(root);

    // Step 1: Let user choose only MAIN files (HTML, PHP, etc.)
    const mainFiles = allFiles.filter(f => !DEPENDENCY_EXT.includes(path.extname(f).toLowerCase()));
    const selectedMain = await vscode.window.showQuickPick(
      mainFiles.map(f => ({ label: path.relative(root, f), file: f, picked: true })),
      { canPickMany: true, placeHolder: "Select main files (HTML, PHP, etc.) — dependencies will be auto-included" }
    );

    if (!selectedMain || selectedMain.length === 0) return;

    // Step 2: Find ALL referenced dependencies
    const referenced = new Set<string>();
    for (const item of selectedMain) {
      if (DEPENDENCY_EXT.includes(path.extname(item.file).toLowerCase())) continue;
      try {
        const content = fs.readFileSync(item.file, 'utf8');
        let match;
        while ((match = REFERENCE_REGEX.exec(content)) !== null) {
          for (let i = 1; i < match.length; i++) {
            if (match[i]) {
              let depPath = match[i].split('?')[0].split('#')[0].trim();
              if (depPath.startsWith('http') || depPath.startsWith('//') || depPath.startsWith('data:')) continue;
              depPath = path.resolve(path.dirname(item.file), depPath);
              if (fs.existsSync(depPath)) referenced.add(depPath);
            }
          }
        }
      } catch (e) { /* skip unreadable files */ }
    }

    // Step 3: Combine selected main + all referenced deps
    const finalFiles = new Set([...selectedMain.map(s => s.file), ...referenced]);

    // Step 4: Choose export folder
    const destUri = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      openLabel: "Export Here",
      title: "Choose Export Folder"
    });
    if (!destUri) return;

    const exportFolder = path.join(destUri[0].fsPath, path.basename(root) + "-export-" + new Date().toISOString().slice(0,10));
    fs.mkdirSync(exportFolder, { recursive: true });

    // Step 5: Copy + minify
    await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: "Exporting smart production build...",
      cancellable: false
    }, async (progress) => {
      let done = 0;
      const total = finalFiles.size;

      for (const file of finalFiles) {
        const relPath = path.relative(root, file);
        const targetPath = path.join(exportFolder, relPath);
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });

        const ext = path.extname(file).toLowerCase();
        try {
          if (ext === '.html') {
            const content = fs.readFileSync(file, 'utf8');
            const result = await minifyHTML(content, { collapseWhitespace: true, removeComments: true, minifyCSS: true, minifyJS: true });
            fs.writeFileSync(targetPath, result);
          } else if (ext === '.css') {
            const content = fs.readFileSync(file, 'utf8');
            const output = new CleanCSS({ level: 2 }).minify(content);
            fs.writeFileSync(targetPath, output.styles);
          } else if (ext === '.js') {
            const content = fs.readFileSync(file, 'utf8');
            const result = await minifyJS(content, { compress: true, mangle: true });
            fs.writeFileSync(targetPath, result.code || content);
          } else {
            fs.copyFileSync(file, targetPath);
          }
        } catch (e) {
          console.warn("Failed:", relPath);
        }

        done++;
        progress.report({ increment: 100 / total, message: `${done}/${total} ${path.basename(file)}` });
      }

      // Generate LEFTOVERS.md
      const unused = allFiles.filter(f => !finalFiles.has(f) && !path.basename(f).startsWith('.'));
      const leftovers = unused.map(f => path.relative(root, f));
      fs.writeFileSync(path.join(exportFolder, "LEFTOVERS.md"), 
`# Leftover Unused Files (${leftovers.length})

These files were **not referenced** in any selected main file and were excluded:

${leftovers.map(f => `- \`${f}\``).join('\n') || 'None — perfect project! 🎉'}
`);

      vscode.window.showInformationMessage(`GENIUS EXPORT READY! ${finalFiles.size} files`, "Open Folder")
        .then(() => vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(exportFolder)));
    });
  });

  context.subscriptions.push(disposable);
}

function getAllFiles(dir: string, files: string[] = []) {
  const items = fs.readdirSync(dir);
  for (const item of items) {
    const fullPath = path.join(dir, item);
    if (fs.statSync(fullPath).isDirectory()) {
      if (!["node_modules", ".git", "dist", "build", ".vscode", "out"].includes(item)) {
        getAllFiles(fullPath, files);
      }
    } else {
      files.push(fullPath);
    }
  }
  return files;
}

export function deactivate() {}