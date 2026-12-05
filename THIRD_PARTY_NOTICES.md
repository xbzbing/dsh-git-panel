# Third-party notices and source availability

This supplement accompanies the generated JavaScript bundles. The project's own code remains under its MIT license; the third-party components below retain their respective licenses and attribution notices.

## Mermaid 12.4.1 and Pele-derived code

Mermaid is distributed under the MIT License, copyright (c) 2014–2022 Knut Sveidqvist. Its complete license is retained in [the Mermaid license copy](third-party-licenses/mermaid-LICENSE.txt).

The layered layout and edge routing code includes material derived from Pele, copyright (c) 2026 kepano, under the MIT License. Mermaid's complete upstream notice, including the affected paths, copyright and permission text, is retained verbatim in [the upstream third-party notices copy](third-party-licenses/mermaid-THIRD_PARTY_NOTICES.txt).

Corresponding source: [Mermaid 12.4.1](https://github.com/mermaid-js/mermaid/tree/mermaid%4012.4.1). This package bundles those upstream modules with esbuild; it does not otherwise modify their source.

## DOMPurify 3.5.1

Copyright (c) Cure53 and other contributors. DOMPurify is dual-licensed under Apache-2.0 or MPL-2.0; this distribution uses the Apache-2.0 option. A complete [Apache License 2.0 copy](third-party-licenses/Apache-2.0.txt) accompanies this package. The original DOMPurify attribution is also retained in the generated Mermaid bundle.

Source: [DOMPurify 3.5.1](https://github.com/cure53/DOMPurify/tree/3.5.1). The upstream sanitizer is bundled and minified, with no project-specific changes to its source.

## CodeMirror view 6.44.2 and search 6.7.3

Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others. These editor components are distributed under the MIT License. Their identical complete license text is retained in [the CodeMirror license copy](third-party-licenses/codemirror-LICENSE.txt).

Sources: [view](https://code.haverbeke.berlin/codemirror/view) and [search](https://code.haverbeke.berlin/codemirror/search). They are bundled and minified in the package-local editor chunk without project-specific source changes.

## ELK / elkjs 0.12.2

This distribution uses the Eclipse Public License 2.0 option of `EPL-2.0 OR GPL-3.0-or-later`. The complete agreement, including upstream notices, is included in [the EPL-2.0 copy](third-party-licenses/elkjs-LICENSE.md).

Original upstream notice:

> Copyright (c) 2017 Kiel University and others.
>
> Copyright (c) 2021 Kiel University and others.
>
> This program and the accompanying materials are made available under the terms of the Eclipse Public License 2.0 which is available at https://www.eclipse.org/legal/epl-2.0.
>
> This Source Code may also be made available under the following Secondary Licenses when the conditions for such availability set forth in the Eclipse Public License v. 2.0 are satisfied: GPL-3.0 which is available at https://www.gnu.org/licenses/gpl-3.0-standalone.html.
>
> SPDX-License-Identifier: EPL-2.0 OR GPL-3.0-or-later

The corresponding source code is available under EPL-2.0. elkjs 0.12.2 is based on ELK 0.12.2; obtaining both source trees supplies the JavaScript wrapper and the Java/Xtend/melk algorithms from which the GWT worker is generated:

- elkjs wrapper and build source: [source tree](https://github.com/kieler/elkjs/tree/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d), [source archive](https://codeload.github.com/kieler/elkjs/zip/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d).
- ELK algorithms: [source tree](https://github.com/eclipse-elk/elk/tree/cd287dc28adc79628ebaaee93d4e47b9e54f4622), [source archive](https://codeload.github.com/eclipse-elk/elk/zip/cd287dc28adc79628ebaaee93d4e47b9e54f4622).
- [Build configuration](https://github.com/kieler/elkjs/blob/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d/build.gradle) and [upstream build instructions](https://github.com/kieler/elkjs/blob/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d/README.md) describe using the matching ELK checkout next to elkjs and generating the worker with GWT.

The prebuilt upstream JavaScript is incorporated into the Mermaid chunk by esbuild and minified; the project does not otherwise modify the ELK algorithms or wrapper. The source links above identify the upstream preferred form for modification and build inputs, not a claim that the generated worker has been independently rebuilt byte for byte here.
