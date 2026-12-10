"use strict";
// Graphite website: language switch (en/pt/es) and download links that point
// straight at the latest GitHub release's files. Works without JS too: the
// HTML is in English and every download link falls back to the releases page.
(function () {
    'use strict';
    document.documentElement.classList.add('js');
    var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var REPO = 'julioczn/graphite';
    var T = {
        pt: {
            'nav.features': 'Recursos',
            'nav.dbs': 'Bancos',
            'db.title': 'Seus bancos, todos no mesmo lugar',
            'db.sub': 'Cada um com a sua linguagem, o seu catálogo e as suas manias — testados contra servidores reais, menos os marcados como beta.',
            'db.rel': 'Relacionais',
            'db.ana': 'Analíticos',
            'db.cloud': 'Data warehouses na nuvem',
            'db.nosql': 'NoSQL',
            'db.nosql.d': 'Todos editáveis na grade, com as colunas de chave travadas. As consultas usam a linguagem de cada banco.',
            'nav.ai': 'AI e agentes',
            'nav.download': 'Download',
            'nav.language': 'Idioma',
            'hero.title': 'Todos os bancos.<br><span class="grad">Um app rápido.</span>',
            'hero.lead': 'SQL, NoSQL e data warehouses na nuvem, lado a lado num app desktop gratuito. Traga a sua própria AI — um assistente embutido e um servidor MCP para Claude Code, Cursor e companhia — e nada é gravado sem o seu OK.',
            'hero.download': 'Download',
            'hero.other': 'Todas as plataformas',
            'hero.fine': "macOS · Windows · Linux (.deb, .rpm, Arch, AppImage) · Grátis, sem conta, sem telemetria",
            'features.title': 'Tudo o que você usa no dia a dia',
            'features.sub': 'Feito para ser rápido no teclado e cuidadoso com os seus dados.',
            'f1.t': '24 bancos, um app',
            'f1.d': 'Relacionais, analíticos, data warehouses na nuvem e NoSQL, com conexões salvas, senhas cifradas pelo chaveiro do sistema e um banco demo para testar — em English, Português ou Español.',
            'f2.t': 'Um editor SQL de verdade',
            'f2.d': 'Autocomplete de tabelas e colunas, execute tudo ou só a instrução sob o cursor, snippets como <code>sel</code> ou <code>ij</code>, formatador, avisos para um <code>UPDATE</code> sem <code>WHERE</code>, modo Vim e um histórico local de cada aba.',
            'f3.t': 'Edite qualquer grade, SQL ou NoSQL',
            'f3.d': 'Duplo clique para editar, defina NULL, exclua linhas e aplique tudo de uma vez — tudo ou nada. Tabelas, resultados de consulta, MongoDB, Redis, Cassandra, DynamoDB e SurrealDB.',
            'f4.t': 'Gere SQL a partir das tabelas',
            'f4.d': 'Botão direito numa tabela para SELECT com JOINs que seguem as chaves estrangeiras, INSERT, UPDATE ou DELETE — prontos para preencher.',
            'f5.t': 'Diagramas ER',
            'f5.d': 'Layout automático, relações inferidas quando o banco não tem FKs, busca, modo só chaves e exportação SVG e PNG.',
            'f6.t': 'Backup, restore, exportação',
            'f6.d': 'Backups .sql e .sql.gz sem pg_dump nem mysqldump, restore em streaming e exportação para Excel, CSV, JSON ou INSERTs sem limite de linhas.',
            'f7.t': 'Transações do seu jeito',
            'f7.d': 'Auto-commit ou modo manual por conexão, com commit e rollback. No PostgreSQL cada instrução ganha um savepoint, então um erro não derruba a transação.',
            'f8.t': 'Vários bancos, lado a lado',
            'f8.d': 'Abra quantas conexões precisar, cada uma na sua aba, e coloque duas uma ao lado da outra para comparar. Cada uma mantém as próprias abas, resultados e transação.',
            'f9.t': 'Conexões seguras',
            'f9.d': 'Túnel SSH por um bastion, TLS que verifica o certificado do servidor por padrão, sua própria CA e certificados de cliente para TLS mútuo. Senhas e chaves ficam cifradas no seu computador.',
            'f10.t': 'Workspaces no seu próprio GitHub',
            'f10.d': 'Agrupe conexões, consultas salvas, snippets e abas abertas por projeto e sincronize por um repositório privado seu — arquivos legíveis, um commit por sincronização. As senhas nunca saem do seu computador.',
            'f11.t': 'Traga suas conexões',
            'f11.d': 'Importe do DBeaver, DataGrip, TablePlus, Beekeeper Studio, pgAdmin, Navicat, MySQL Workbench, HeidiSQL e mais 5. As senhas salvas vêm junto quando a ferramenta as guarda nos próprios arquivos.',
            'f12.t': 'Continua de onde você parou',
            'f12.d': 'As abas voltam quando você reconecta, até em outro computador. Os seus próprios snippets expandem no editor. E o app se atualiza sozinho, conferido com o SHA-256 do GitHub.',
            'f13.t': 'Tabelas, funções e o resto',
            'f13.d': 'Desenhe uma tabela num formulário e veja o <code>CREATE</code> ou <code>ALTER</code> antes de rodar. Views, funções, procedures, triggers e sequences ficam embaixo das tabelas, com o código a um clique e Encontrar usos para cada uma.',
            'f14.t': 'Traga dados, leve para outro lugar',
            'f14.d': 'Consulte arquivos CSV, Excel e Parquet com SQL do jeito que estão, importe CSV, JSON ou Excel com mapeamento de colunas e tipos sugeridos, copie tabelas ou resultados para outra conexão — até de outro banco — e preencha uma tabela com dados de teste realistas.',
            'f15.t': 'Planos, comparações e gráficos',
            'f15.d': 'Leia o <code>EXPLAIN</code> como árvore com tempos reais, compare dois schemas ou duas tabelas e receba o script que deixa os dois iguais, faça gráficos de um resultado e acompanhe sessões e locks na aba de administração.',
            'dl.win': "Windows 10 ou 11, x64. O instalador não pede administrador e mantém o app atualizado; ou use o zip portátil.",
            'dl.win.setup': "Instalador · .exe",
            'dl.win.zip': "Portátil · .zip",
            'dl.ss.t': "“O Windows protegeu o computador”?",
            'dl.ss.d': "O instalador ainda não tem assinatura de código, então o SmartScreen pergunta antes. Clique em “Mais informações” e depois em “Executar assim mesmo”.",
            "cmp.yes": "Sim",
            "cmp.no": "Não",
            "cmp.r.price": "Preço",
            "cmp.free": "Grátis",
            "cmp.p.dbeaver": "Grátis · PRO a partir de US$ 113/ano",
            "cmp.p.datagrip": "Grátis para uso não comercial · US$ 109/ano",
            "cmp.p.tableplus": "Grátis com limites (2 abas) · a partir de US$ 99",
            "cmp.p.beekeeper": "Grátis · pago a partir de US$ 9/mês",
            "cmp.p.navicat": "Lite grátis · Premium US$ 749,99/ano",
            "cmp.p.dbgate": "Grátis · Premium US$ 120/ano",
            "cmp.r.oss": "Código aberto",
            "cmp.o.bk": "GPL-3.0 (Community)",
            "cmp.r.os": "Plataformas",
            "cmp.r.nosql": "MongoDB e Redis, grátis",
            "cmp.pro": "Só no PRO",
            "cmp.n.bk": "Redis; MongoDB pago",
            "cmp.r.wh": "Snowflake e BigQuery, grátis",
            "cmp.w.bk": "BigQuery; Snowflake pago",
            "cmp.w.nv": "Snowflake",
            "cmp.r.more": "DynamoDB, SurrealDB, Turso, grátis",
            "cmp.m.db": "Turso",
            "cmp.m.dg": "DynamoDB",
            "cmp.m.tp": "DynamoDB, Turso",
            "cmp.paid": "Pago",
            "cmp.r.ai": "AI embutida com a sua chave ou um modelo local, grátis",
            "cmp.a.db": "OpenAI ou Copilot; outros no PRO",
            "cmp.yes1": "✓ ¹",
            "cmp.a.pg": "✓ desligada por padrão",
            "cmp.r.mcp": "Servidor MCP para agentes (Claude Code, Cursor…)",
            "cmp.ro": "Só leitura",
            "cmp.r.multi": "Várias conexões ao mesmo tempo, lado a lado",
            "cmp.c.win": "Lado a lado só em janelas separadas",
            "cmp.c.bk": "Uma conexão por janela",
            "cmp.c.dbg": "Lado a lado só no Premium",
            "cmp.r.sync": "Sincronizar conexões e consultas salvas",
            "cmp.s.g": "Seu repositório privado no GitHub, grátis",
            "cmp.s.db": "Git no Enterprise e no Ultimate",
            "cmp.s.dg": "Arquivos do projeto no seu VCS",
            "cmp.s.tp": "Conexões via iCloud ou Dropbox",
            "cmp.s.bk": "Workspaces na nuvem, pago",
            "cmp.s.nv": "Navicat Cloud",
            "cmp.s.dbg": "Nuvem, 5 conexões grátis",
            "cmp.r.import": "Importar conexões de outras ferramentas",
            "cmp.i.g": "13 ferramentas",
            "cmp.i.db": "6 ferramentas",
            "cmp.r.imp": "Importar CSV e Excel, grátis",
            "cmp.im.db": "CSV; Excel no PRO",
            "cmp.im.csv": "Só CSV",
            "cmp.im.nv": "CSV; Excel pago",
            "cmp.r.files": "Consultar arquivos CSV, Excel e Parquet com SQL, grátis",
            "cmp.f.db": "Só CSV; Excel e Parquet pagos",
            "cmp.r.xlsx": "Exportar para Excel (.xlsx), grátis",
            "cmp.x.bk": "Só resultados de consulta",
            "cmp.r.xfer": "Copiar tabelas entre conexões, até de bancos diferentes",
            "cmp.x.tp": "O banco inteiro, mesmo motor",
            "cmp.r.plan": "Plano de execução visual, grátis",
            "cmp.pl.db": "Em tabela; diagrama no PRO",
            "cmp.r.scmp": "Comparar schemas com script de migração, grátis",
            "cmp.sc.db": "Só relatório; script no PRO",
            "cmp.r.dcmp": "Comparar dados com script de sincronização, grátis",
            "cmp.dc.dg": "Mostra a diferença, sem script",
            "cmp.r.mock": "Gerador de dados de teste, grátis",
            "cmp.mk.dg": "Plugin de terceiros",
            "cmp.r.chart": "Gráficos de resultados, grátis",
            "cmp.r.sess": "Sessões e locks, com cancelar e encerrar",
            "cmp.ss.tp": "Lista de processos, sem locks",
            "cmp.r.er": "Diagramas ER, grátis",
            "cmp.prem": "Só no Premium",
            "cmp.r.backup": "Backup e restauração",
            "cmp.b.g": "Embutido, sem precisar do pg_dump",
            "cmp.b.db": "Via pg_dump / mysqldump",
            "cmp.b.dg": "Via ferramentas externas",
            "cmp.b.dbg": "Em parte",
            "cmp.r.size": "Download para macOS (Apple Silicon)",
            "nav.compare": "Comparativo",
            "cmp.eyebrow": "Benchmark",
            "cmp.title": "Como o Graphite se compara",
            "cmp.sub": "As versões gratuitas dos clientes de banco mais usados, lado a lado — inclusive onde o Graphite fica para trás.",
            "cmp.feature": "Versão gratuita",
            "cmp.size.t": "Tamanho do download",
            "cmp.size.d": "macOS, Apple Silicon, última versão de cada um. Menor é melhor.",
            "cmp.note": "Conferido em 10 de dezembro de 2026 no site, na página de preços, na documentação e nas versões de cada fornecedor. ✓ quer dizer incluído na versão gratuita; — quer dizer não oferecido, ou não encontrado na documentação do fornecedor. Preços em dólares, no plano pago mais barato. ¹ O TablePlus não diz se AI e MCP funcionam na versão gratuita.",
            "cmp.fix": "Algo desatualizado? Abra uma issue.",
            'ai.eyebrow': 'AI do seu jeito',
            'ai.title': 'Conecte a sua própria AI. A palavra final é sua.',
            'ai.sub': 'Use o assistente embutido com a API da Anthropic ou qualquer provedor compatível com OpenAI — inclusive modelos locais com Ollama ou LM Studio — ou deixe Claude Code, Cursor, VS Code e Claude Desktop usarem as suas conexões via MCP.',
            'ai.c1.t': 'Leitura é somente leitura, de verdade.',
            'ai.c1.d': 'Onde o banco consegue garantir (PostgreSQL, MySQL, Oracle, Trino…), as leituras rodam sem pedir, com timeout e limite de linhas, e escritas disfarçadas falham. Nos demais, toda consulta espera por você.',
            'ai.c2.t': 'Toda escrita precisa da sua aprovação.',
            'ai.c2.d': 'Você vê quem pediu, onde e cada instrução. Scripts aprovados rodam numa transação.',
            'ai.c3.t': 'As suas chaves continuam suas.',
            'ai.c3.d': 'Cifradas no seu computador, uma por provedor, nunca mostradas de novo nem enviadas a outro lugar.',
            'ai.c4.t': 'Servidor MCP só local.',
            'ai.c4.d': 'Escuta em 127.0.0.1 com token e recusa requisições de navegador. Toda chamada fica registrada.',
            'mcp.title': 'Conecte um agente com uma linha',
            'mcp.d': 'Ligue o servidor MCP em AI e agentes → Agentes externos e copie o comando do seu cliente. O Graphite mostra a configuração exata com o seu token.',
            'dl.title': 'Download',
            'dl.sub': 'Gratuito, sem conta, sem telemetria.',
            'dl.mac': 'Apple Silicon (M1 ou mais novo) ou Intel.',
            'dl.gk.t': '“Não é possível abrir o Graphite”?',
            'dl.gk.d': 'O app ainda não é notarizado pela Apple. Abra Ajustes do Sistema → Privacidade e Segurança e clique em “Abrir Mesmo Assim”, ou rode:',
            'dl.linux': "x64. Os pacotes criam o atalho no menu e o comando graphite; o AppImage roda em qualquer distribuição.",
            'dl.src.t': 'A partir do código',
            'dl.src.d': "Node.js 22+:",
            'dl.upd.t': 'Instale uma vez e ele se mantém atualizado.',
            'dl.upd.d': 'O Graphite percebe quando sai uma versão nova, mostra o que mudou, baixa o pacote certo, confere com o SHA-256 do GitHub e reinicia já na versão nova. A partir da 0.9.0; dá para desligar a verificação.',
            'foot.license': 'licença MIT',
            'foot.releases': 'Versões',
            'foot.changelog': 'Changelog',
            'foot.issues': 'Reportar um problema',
            'alt.query': 'Graphite executando uma consulta SQL com JOINs e mostrando a grade de resultados',
            'alt.approval': 'Janela de aprovação: um agente MCP pede para executar um UPDATE e o Graphite espera o usuário',
            'alt.er': 'Diagrama ER do banco demo',
            'alt.mcp': 'Configuração do servidor MCP com a configuração do cliente pronta para copiar',
            'dl.for': 'Download para {os}',
            'dl.version': 'Versão atual: {v}.',
            'hero.changelog': 'Veja o que mudou em cada versão',
            'hero.verb': 'Consulte, edite e explore',
            'hero.verb.sr': 'PostgreSQL, MySQL, MongoDB, Redis, DynamoDB e mais 19 bancos',
            'hero.star': 'Estrela no GitHub',
            'st.db': 'bancos num só app',
            'st.nosql': 'bancos NoSQL, editáveis na grade',
            'st.ai': 'jeitos de usar AI: nuvem, local ou MCP',
            'st.tel': 'contas, anúncios ou telemetria',
            'show.query': 'Editor SQL',
            'show.table': 'Edição de dados',
            'show.er': 'Diagramas ER',
            'show.mcp': 'MCP para agentes',
            'marquee': 'Bancos suportados',
            'alt.table': 'Editando as linhas de uma tabela na grade',
            'final.t': 'Chega de pular entre clientes de banco.',
            'final.d': 'Postgres de manhã, Mongo depois do almoço, aquela tabela do DynamoDB às 2 da manhã — um app, um atalho, um lugar para todas as suas conexões.',
            'meta.title': 'Graphite — Cliente de banco de dados gratuito para PostgreSQL, MySQL, MongoDB e mais 21',
            'meta.desc': 'Cliente de banco de dados gratuito e open source para macOS, Windows e Linux. Consulte e edite PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, DynamoDB, ClickHouse e mais 16, com assistente de IA e servidor MCP.',
            'faq.title': 'Perguntas frequentes',
            'faq.q1': 'O Graphite é gratuito?',
            'faq.a1': 'Sim. O Graphite é gratuito e open source, com licença MIT: sem conta, sem anúncios, sem telemetria e sem versão paga.',
            'faq.q2': 'Quais bancos de dados o Graphite suporta?',
            'faq.a2': '24: PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, Oracle, CockroachDB, TiDB, Firebird, GreengageDB, libSQL / Turso, ClickHouse, DuckDB, Trino, StarRocks, Snowflake, BigQuery, Amazon Redshift, MongoDB, Redis / Valkey, Apache Cassandra, ScyllaDB, Amazon DynamoDB e SurrealDB.',
            'faq.q3': 'Funciona no Windows, no macOS e no Linux?',
            'faq.a3': 'Sim. macOS em Apple Silicon e Intel; Windows 10 e 11, com instalador ou zip portátil; e Linux, com pacotes para Debian e Ubuntu (.deb), Fedora, RHEL e Rocky (.rpm), Arch e um AppImage portátil.',
            'faq.q4': 'O Graphite é uma alternativa ao DBeaver, TablePlus, DataGrip ou Beekeeper Studio?',
            'faq.a4': 'Ele cobre o mesmo trabalho do dia a dia (navegar, consultar, editar linhas na grade, desenhar tabelas, importar dados, planos de execução, comparar schemas e dados, diagramas ER, backup e exportação) para bancos SQL e NoSQL num app só. E importa suas conexões salvas de 13 ferramentas, entre elas DBeaver, DataGrip, Beekeeper Studio, TablePlus, Navicat, pgAdmin, MySQL Workbench e HeidiSQL.',
            'faq.q5': 'Dá para usar IA com os meus bancos?',
            'faq.a5': 'Sim, com a sua própria chave. O assistente embutido funciona com a API da Anthropic ou qualquer provedor compatível com a OpenAI, inclusive modelos locais com Ollama ou LM Studio. Claude Code, Cursor, VS Code e Claude Desktop podem usar suas conexões pelo servidor MCP embutido. Toda escrita espera a sua aprovação.',
            'faq.q6': 'Onde ficam as minhas senhas?',
            'faq.a6': 'Só no seu computador, cifradas pelo chaveiro do sistema operacional. Quando você sincroniza um workspace com o seu repositório no GitHub, as senhas ficam de fora.',
            'foot.faq': 'Perguntas frequentes',
        },
        es: {
            'nav.features': 'Funciones',
            'nav.dbs': 'Bases de datos',
            'db.title': 'Tus bases de datos, todas en un mismo lugar',
            'db.sub': 'Cada una con su lenguaje, su catálogo y sus manías — probadas con servidores reales, salvo las marcadas como beta.',
            'db.rel': 'Relacionales',
            'db.ana': 'Analíticas',
            'db.cloud': 'Data warehouses en la nube',
            'db.nosql': 'NoSQL',
            'db.nosql.d': 'Todas editables en la tabla, con las columnas clave bloqueadas. Las consultas usan el lenguaje de cada base.',
            'nav.ai': 'IA y agentes',
            'nav.download': 'Descargar',
            'nav.language': 'Idioma',
            'hero.title': 'Todas las bases.<br><span class="grad">Una app rápida.</span>',
            'hero.lead': 'SQL, NoSQL y data warehouses en la nube, lado a lado en una app de escritorio gratuita. Trae tu propia IA — un asistente integrado y un servidor MCP para Claude Code, Cursor y compañía — y nada se escribe sin tu OK.',
            'hero.download': 'Descargar',
            'hero.other': 'Todas las plataformas',
            'hero.fine': "macOS · Windows · Linux (.deb, .rpm, Arch, AppImage) · Gratis, sin cuenta, sin telemetría",
            'features.title': 'Todo lo que usas a diario',
            'features.sub': 'Hecho para ser rápido con el teclado y cuidadoso con tus datos.',
            'f1.t': '24 bases de datos, una app',
            'f1.d': 'Relacionales, analíticas, data warehouses en la nube y NoSQL, con conexiones guardadas, contraseñas cifradas por el llavero del sistema y una base de datos demo para probar — en English, Português o Español.',
            'f2.t': 'Un editor SQL de verdad',
            'f2.d': 'Autocompletado de tablas y columnas, ejecuta todo o solo la instrucción bajo el cursor, snippets como <code>sel</code> o <code>ij</code>, formateador, avisos para un <code>UPDATE</code> sin <code>WHERE</code>, modo Vim y un historial local de cada pestaña.',
            'f3.t': 'Edita cualquier tabla, SQL o NoSQL',
            'f3.d': 'Doble clic para editar, establece NULL, elimina filas y aplica todo de una vez — todo o nada. Tablas, resultados de consultas, MongoDB, Redis, Cassandra, DynamoDB y SurrealDB.',
            'f4.t': 'Genera SQL desde las tablas',
            'f4.d': 'Clic derecho en una tabla para SELECT con JOINs que siguen las claves foráneas, INSERT, UPDATE o DELETE — listos para completar.',
            'f5.t': 'Diagramas ER',
            'f5.d': 'Diseño automático, relaciones inferidas cuando la base de datos no tiene claves foráneas, búsqueda, vista solo de claves y exportación SVG y PNG.',
            'f6.t': 'Copias de seguridad, restauración, exportación',
            'f6.d': 'Copias .sql y .sql.gz sin pg_dump ni mysqldump, restauración en streaming y exportación a Excel, CSV, JSON o INSERTs sin límite de filas.',
            'f7.t': 'Transacciones a tu manera',
            'f7.d': 'Auto-commit o modo manual por conexión, con commit y rollback. En PostgreSQL cada instrucción tiene un savepoint, así un error no hunde la transacción.',
            'f8.t': 'Varias bases de datos, lado a lado',
            'f8.d': 'Abre todas las conexiones que necesites, cada una en su pestaña, y pon dos una al lado de la otra para comparar. Cada una mantiene sus propias pestañas, resultados y transacción.',
            'f9.t': 'Conexiones seguras',
            'f9.d': 'Túnel SSH a través de un bastión, TLS que verifica el certificado del servidor por defecto, tu propia CA y certificados de cliente para TLS mutuo. Las contraseñas y claves quedan cifradas en tu equipo.',
            'f10.t': 'Workspaces en tu propio GitHub',
            'f10.d': 'Agrupa conexiones, consultas guardadas, snippets y pestañas abiertas por proyecto y sincronízalos con un repositorio privado tuyo — archivos legibles, un commit por sincronización. Las contraseñas nunca salen de tu equipo.',
            'f11.t': 'Trae tus conexiones',
            'f11.d': 'Importa desde DBeaver, DataGrip, TablePlus, Beekeeper Studio, pgAdmin, Navicat, MySQL Workbench, HeidiSQL y 5 más. Las contraseñas guardadas vienen incluidas cuando la herramienta las guarda en sus propios archivos.',
            'f12.t': 'Sigue donde lo dejaste',
            'f12.d': 'Las pestañas vuelven al reconectar, incluso en otro equipo. Tus propios snippets se expanden en el editor. Y la app se actualiza sola, verificada con el SHA-256 de GitHub.',
            'f13.t': 'Tablas, funciones y lo demás',
            'f13.d': 'Diseña una tabla en un formulario y ve el <code>CREATE</code> o <code>ALTER</code> antes de ejecutarlo. Vistas, funciones, procedimientos, triggers y secuencias aparecen bajo las tablas, con su código a un clic y Buscar usos para cada una.',
            'f14.t': 'Trae datos, llévalos a otro lado',
            'f14.d': 'Consulta archivos CSV, Excel y Parquet con SQL tal como están, importa CSV, JSON o Excel con mapeo de columnas y tipos sugeridos, copia tablas o resultados a otra conexión — incluso de otro motor — y llena una tabla con datos de prueba realistas.',
            'f15.t': 'Planes, comparaciones y gráficos',
            'f15.d': 'Lee el <code>EXPLAIN</code> como árbol con tiempos reales, compara dos esquemas o dos tablas y obtén el script que los iguala, grafica un resultado y vigila sesiones y bloqueos en la pestaña de administración.',
            'dl.win': "Windows 10 u 11, x64. El instalador no pide administrador y mantiene la app actualizada; o usa el zip portátil.",
            'dl.win.setup': "Instalador · .exe",
            'dl.win.zip': "Portátil · .zip",
            'dl.ss.t': "“Windows protegió su PC”?",
            'dl.ss.d': "El instalador aún no tiene firma de código, así que SmartScreen pregunta antes. Haz clic en “Más información” y luego en “Ejecutar de todas formas”.",
            "cmp.yes": "Sí",
            "cmp.no": "No",
            "cmp.r.price": "Precio",
            "cmp.free": "Gratis",
            "cmp.p.dbeaver": "Gratis · PRO desde US$ 113/año",
            "cmp.p.datagrip": "Gratis para uso no comercial · US$ 109/año",
            "cmp.p.tableplus": "Gratis con límites (2 pestañas) · desde US$ 99",
            "cmp.p.beekeeper": "Gratis · pago desde US$ 9/mes",
            "cmp.p.navicat": "Lite gratis · Premium US$ 749,99/año",
            "cmp.p.dbgate": "Gratis · Premium US$ 120/año",
            "cmp.r.oss": "Código abierto",
            "cmp.o.bk": "GPL-3.0 (Community)",
            "cmp.r.os": "Plataformas",
            "cmp.r.nosql": "MongoDB y Redis, gratis",
            "cmp.pro": "Solo en PRO",
            "cmp.n.bk": "Redis; MongoDB de pago",
            "cmp.r.wh": "Snowflake y BigQuery, gratis",
            "cmp.w.bk": "BigQuery; Snowflake de pago",
            "cmp.w.nv": "Snowflake",
            "cmp.r.more": "DynamoDB, SurrealDB, Turso, gratis",
            "cmp.m.db": "Turso",
            "cmp.m.dg": "DynamoDB",
            "cmp.m.tp": "DynamoDB, Turso",
            "cmp.paid": "De pago",
            "cmp.r.ai": "IA integrada con tu clave o un modelo local, gratis",
            "cmp.a.db": "OpenAI o Copilot; otros en PRO",
            "cmp.yes1": "✓ ¹",
            "cmp.a.pg": "✓ desactivada por defecto",
            "cmp.r.mcp": "Servidor MCP para agentes (Claude Code, Cursor…)",
            "cmp.ro": "Solo lectura",
            "cmp.r.multi": "Varias conexiones a la vez, lado a lado",
            "cmp.c.win": "Lado a lado solo en ventanas separadas",
            "cmp.c.bk": "Una conexión por ventana",
            "cmp.c.dbg": "Lado a lado solo en Premium",
            "cmp.r.sync": "Sincronizar conexiones y consultas guardadas",
            "cmp.s.g": "Tu repositorio privado en GitHub, gratis",
            "cmp.s.db": "Git en Enterprise y Ultimate",
            "cmp.s.dg": "Archivos del proyecto en tu VCS",
            "cmp.s.tp": "Conexiones vía iCloud o Dropbox",
            "cmp.s.bk": "Workspaces en la nube, de pago",
            "cmp.s.nv": "Navicat Cloud",
            "cmp.s.dbg": "Nube, 5 conexiones gratis",
            "cmp.r.import": "Importar conexiones de otras herramientas",
            "cmp.i.g": "13 herramientas",
            "cmp.i.db": "6 herramientas",
            "cmp.r.imp": "Importar CSV y Excel, gratis",
            "cmp.im.db": "CSV; Excel en PRO",
            "cmp.im.csv": "Solo CSV",
            "cmp.im.nv": "CSV; Excel de pago",
            "cmp.r.files": "Consultar archivos CSV, Excel y Parquet con SQL, gratis",
            "cmp.f.db": "Solo CSV; Excel y Parquet de pago",
            "cmp.r.xlsx": "Exportar a Excel (.xlsx), gratis",
            "cmp.x.bk": "Solo resultados de consultas",
            "cmp.r.xfer": "Copiar tablas entre conexiones, incluso de otro motor",
            "cmp.x.tp": "La base entera, mismo motor",
            "cmp.r.plan": "Plan de ejecución visual, gratis",
            "cmp.pl.db": "En tabla; diagrama en PRO",
            "cmp.r.scmp": "Comparar esquemas con script de migración, gratis",
            "cmp.sc.db": "Solo informe; script en PRO",
            "cmp.r.dcmp": "Comparar datos con script de sincronización, gratis",
            "cmp.dc.dg": "Muestra la diferencia, sin script",
            "cmp.r.mock": "Generador de datos de prueba, gratis",
            "cmp.mk.dg": "Plugin de terceros",
            "cmp.r.chart": "Gráficos de resultados, gratis",
            "cmp.r.sess": "Sesiones y bloqueos, con cancelar y terminar",
            "cmp.ss.tp": "Lista de procesos, sin bloqueos",
            "cmp.r.er": "Diagramas ER, gratis",
            "cmp.prem": "Solo en Premium",
            "cmp.r.backup": "Copia de seguridad y restauración",
            "cmp.b.g": "Integrado, sin pg_dump",
            "cmp.b.db": "Vía pg_dump / mysqldump",
            "cmp.b.dg": "Vía herramientas externas",
            "cmp.b.dbg": "En parte",
            "cmp.r.size": "Descarga para macOS (Apple Silicon)",
            "nav.compare": "Comparativa",
            "cmp.eyebrow": "Benchmark",
            "cmp.title": "Cómo se compara Graphite",
            "cmp.sub": "Las versiones gratuitas de los clientes de bases de datos más usados, lado a lado — incluso donde Graphite se queda atrás.",
            "cmp.feature": "Versión gratuita",
            "cmp.size.t": "Tamaño de la descarga",
            "cmp.size.d": "macOS, Apple Silicon, última versión de cada uno. Menos es mejor.",
            "cmp.note": "Verificado el 10 de diciembre de 2026 en el sitio, la página de precios, la documentación y las versiones de cada proveedor. ✓ significa incluido en la versión gratuita; — significa no ofrecido, o no encontrado en la documentación del proveedor. Precios en dólares, plan de pago más barato. ¹ TablePlus no dice si la IA y MCP funcionan en su versión gratuita.",
            "cmp.fix": "¿Algo desactualizado? Abre un issue.",
            'ai.eyebrow': 'IA a tu manera',
            'ai.title': 'Conecta tu propia IA. La última palabra es tuya.',
            'ai.sub': 'Usa el asistente integrado con la API de Anthropic o cualquier proveedor compatible con OpenAI — incluidos modelos locales con Ollama o LM Studio — o deja que Claude Code, Cursor, VS Code y Claude Desktop usen tus conexiones mediante MCP.',
            'ai.c1.t': 'Las lecturas son de solo lectura, de verdad.',
            'ai.c1.d': 'Donde la base de datos puede garantizarlo (PostgreSQL, MySQL, Oracle, Trino…), las lecturas se ejecutan sin preguntar, con tiempo y filas limitados, y las escrituras disfrazadas fallan. En las demás, cada consulta te espera.',
            'ai.c2.t': 'Cada escritura necesita tu aprobación.',
            'ai.c2.d': 'Ves quién lo pidió, dónde y cada instrucción. Los scripts aprobados se ejecutan en una transacción.',
            'ai.c3.t': 'Tus claves siguen siendo tuyas.',
            'ai.c3.d': 'Cifradas en tu equipo, una por proveedor, nunca se vuelven a mostrar ni se envían a otro lugar.',
            'ai.c4.t': 'Servidor MCP solo local.',
            'ai.c4.d': 'Escucha en 127.0.0.1 con un token y rechaza solicitudes del navegador. Cada llamada queda registrada.',
            'mcp.title': 'Conecta un agente con una línea',
            'mcp.d': 'Activa el servidor MCP en IA y agentes → Agentes externos y copia el comando de tu cliente. Graphite muestra la configuración exacta con tu token.',
            'dl.title': 'Descargar',
            'dl.sub': 'Gratis, sin cuenta, sin telemetría.',
            'dl.mac': 'Apple Silicon (M1 o más reciente) o Intel.',
            'dl.gk.t': '¿“No se puede abrir Graphite”?',
            'dl.gk.d': 'La app aún no está notarizada por Apple. Abre Configuración del Sistema → Privacidad y seguridad y haz clic en “Abrir de todos modos”, o ejecuta:',
            'dl.linux': "x64. Los paquetes crean la entrada del menú y el comando graphite; el AppImage funciona en cualquier distribución.",
            'dl.src.t': 'Desde el código',
            'dl.src.d': "Node.js 22+:",
            'dl.upd.t': 'Instálalo una vez y se mantiene actualizado.',
            'dl.upd.d': 'Graphite detecta cuando sale una versión nueva, muestra qué cambió, descarga el paquete correcto, lo verifica con el SHA-256 de GitHub y se reinicia en la versión nueva. Desde la 0.9.0; puedes desactivar la verificación.',
            'foot.license': 'licencia MIT',
            'foot.releases': 'Versiones',
            'foot.changelog': 'Changelog',
            'foot.issues': 'Reportar un problema',
            'alt.query': 'Graphite ejecutando una consulta SQL con JOINs y mostrando la tabla de resultados',
            'alt.approval': 'Diálogo de aprobación: un agente MCP pide ejecutar un UPDATE y Graphite espera al usuario',
            'alt.er': 'Diagrama ER de la base de datos demo',
            'alt.mcp': 'Configuración del servidor MCP con la configuración del cliente lista para copiar',
            'dl.for': 'Descargar para {os}',
            'dl.version': 'Versión actual: {v}.',
            'hero.changelog': 'Mira qué cambió en cada versión',
            'hero.verb': 'Consulta, edita y explora',
            'hero.verb.sr': 'PostgreSQL, MySQL, MongoDB, Redis, DynamoDB y 19 bases de datos más',
            'hero.star': 'Estrella en GitHub',
            'st.db': 'bases de datos en una app',
            'st.nosql': 'motores NoSQL, editables en la tabla',
            'st.ai': 'formas de usar IA: nube, local o MCP',
            'st.tel': 'cuentas, anuncios o telemetría',
            'show.query': 'Editor SQL',
            'show.table': 'Edición de datos',
            'show.er': 'Diagramas ER',
            'show.mcp': 'MCP para agentes',
            'marquee': 'Bases de datos compatibles',
            'alt.table': 'Editando las filas de una tabla',
            'final.t': 'Deja de saltar entre clientes de bases de datos.',
            'final.d': 'Postgres por la mañana, Mongo después del almuerzo, esa tabla de DynamoDB a las 2 de la madrugada — una app, un atajo, un lugar para todas tus conexiones.',
            'meta.title': 'Graphite — Cliente de bases de datos gratuito para PostgreSQL, MySQL, MongoDB y 21 más',
            'meta.desc': 'Cliente de bases de datos gratuito y de código abierto para macOS, Windows y Linux. Consulta y edita PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, DynamoDB, ClickHouse y 16 más, con asistente de IA y servidor MCP.',
            'faq.title': 'Preguntas frecuentes',
            'faq.q1': '¿Graphite es gratis?',
            'faq.a1': 'Sí. Graphite es gratuito y de código abierto, con licencia MIT: sin cuenta, sin anuncios, sin telemetría y sin versión de pago.',
            'faq.q2': '¿Qué bases de datos soporta Graphite?',
            'faq.a2': '24: PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, Oracle, CockroachDB, TiDB, Firebird, GreengageDB, libSQL / Turso, ClickHouse, DuckDB, Trino, StarRocks, Snowflake, BigQuery, Amazon Redshift, MongoDB, Redis / Valkey, Apache Cassandra, ScyllaDB, Amazon DynamoDB y SurrealDB.',
            'faq.q3': '¿Funciona en Windows, macOS y Linux?',
            'faq.a3': 'Sí. macOS en Apple Silicon e Intel; Windows 10 y 11, con instalador o zip portátil; y Linux, con paquetes para Debian y Ubuntu (.deb), Fedora, RHEL y Rocky (.rpm), Arch y un AppImage portátil.',
            'faq.q4': '¿Graphite es una alternativa a DBeaver, TablePlus, DataGrip o Beekeeper Studio?',
            'faq.a4': 'Cubre el mismo trabajo diario (navegar, consultar, editar filas en la grilla, diseñar tablas, importar datos, planes de ejecución, comparar esquemas y datos, diagramas ER, backup y exportación) para bases SQL y NoSQL en una sola app. Además importa tus conexiones guardadas de 13 herramientas, entre ellas DBeaver, DataGrip, Beekeeper Studio, TablePlus, Navicat, pgAdmin, MySQL Workbench y HeidiSQL.',
            'faq.q5': '¿Puedo usar IA con mis bases de datos?',
            'faq.a5': 'Sí, con tu propia clave. El asistente integrado funciona con la API de Anthropic o cualquier proveedor compatible con OpenAI, incluidos modelos locales con Ollama o LM Studio. Claude Code, Cursor, VS Code y Claude Desktop pueden usar tus conexiones a través del servidor MCP integrado. Toda escritura espera tu aprobación.',
            'faq.q6': '¿Dónde se guardan mis contraseñas?',
            'faq.a6': 'Solo en tu computadora, cifradas con el llavero del sistema operativo. Cuando sincronizas un workspace con tu repositorio de GitHub, las contraseñas se quedan fuera.',
            'foot.faq': 'Preguntas frecuentes',
        },
    };
    var EN_EXTRA = { 'dl.for': 'Download for {os}', 'dl.version': 'Current version: {v}.' };
    // English is the HTML itself; remember it so switching back works.
    var original = {};
    document.querySelectorAll('[data-i18n]').forEach(function (el) { original[el.dataset.i18n] = el.innerHTML; });
    document.querySelectorAll('[data-i18n-alt]').forEach(function (el) { original[el.dataset.i18nAlt] = el.alt; });
    document.querySelectorAll('[data-i18n-aria]').forEach(function (el) { original[el.dataset.i18nAria] = el.getAttribute('aria-label'); });
    var lang = 'en';
    var release = null;
    function tr(key, params) {
        var s = (T[lang] && T[lang][key]) || EN_EXTRA[key] || original[key] || key;
        if (params)
            s = s.replace(/\{(\w+)\}/g, function (m, k) { return k in params ? params[k] : m; });
        return s;
    }
    // Search engines index each language at its own URL (?lang=pt, ?lang=es; see
    // the hreflang links): title, description and canonical follow the language.
    var BASE = 'https://julioczn.github.io/graphite/';
    var head = {
        title: document.title,
        desc: document.querySelector('meta[name="description"]').content,
    };
    function applyHead() {
        document.title = lang === 'en' ? head.title : tr('meta.title');
        document.querySelector('meta[name="description"]').content = lang === 'en' ? head.desc : tr('meta.desc');
        var canonical = document.querySelector('link[data-canonical]');
        if (canonical)
            canonical.href = lang === 'en' ? BASE : BASE + '?lang=' + lang;
    }
    function urlLang() {
        var m = /[?&]lang=(en|pt|es)\b/.exec(location.search);
        return m ? m[1] : null;
    }
    function apply(next) {
        lang = T[next] ? next : 'en';
        document.documentElement.lang = { en: 'en', pt: 'pt-BR', es: 'es' }[lang];
        applyHead();
        document.querySelectorAll('[data-i18n]').forEach(function (el) {
            // Only our own static strings are inserted (some contain <code>).
            el.innerHTML = lang === 'en' ? original[el.dataset.i18n] : tr(el.dataset.i18n);
        });
        document.querySelectorAll('[data-i18n-alt]').forEach(function (el) {
            el.alt = lang === 'en' ? original[el.dataset.i18nAlt] : tr(el.dataset.i18nAlt);
        });
        document.querySelectorAll('[data-i18n-aria]').forEach(function (el) {
            el.setAttribute('aria-label', lang === 'en' ? original[el.dataset.i18nAria] : tr(el.dataset.i18nAria));
        });
        document.getElementById('lang').value = lang;
        renderDownloads();
    }
    // --- downloads --------------------------------------------------------------
    function detectOs() {
        var p = ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '').toLowerCase();
        var ua = navigator.userAgent.toLowerCase();
        if (p.indexOf('mac') >= 0 || ua.indexOf('mac os') >= 0)
            return 'mac';
        if (p.indexOf('win') >= 0 || ua.indexOf('windows') >= 0)
            return 'win';
        if (p.indexOf('linux') >= 0 || ua.indexOf('linux') >= 0)
            return ua.indexOf('android') >= 0 ? null : 'linux';
        return null;
    }
    var OS_NAME = { mac: 'macOS', win: 'Windows', linux: 'Linux' };
    // The browser rarely says which distribution; Fedora's Firefox does.
    var primaryFor = function (os) {
        if (os === 'mac')
            return 'mac-arm64';
        if (os === 'win')
            return 'win';
        return navigator.userAgent.toLowerCase().indexOf('fedora') >= 0 ? 'rpm' : 'deb';
    };
    var MATCH = {
        'mac-arm64': /-arm64\.dmg$/,
        'mac-x64': /-x64\.dmg$/,
        deb: /_amd64\.deb$/,
        rpm: /\.x86_64\.rpm$/,
        pacman: /^graphite-dbclient-.*-x86_64\.pacman$/,
        appimage: /\.AppImage$/,
        win: /^Graphite-Setup-[\d.]+\.exe$/,
        'win-zip': /-win-x64\.zip$/,
    };
    function renderDownloads() {
        var os = detectOs();
        document.querySelectorAll('[data-dl="primary"]').forEach(function (primary) {
            var label = primary.querySelector('[data-dl-label]');
            if (os) {
                primary.dataset.target = primaryFor(os);
                label.textContent = tr('dl.for', { os: OS_NAME[os] });
            }
            else {
                primary.dataset.target = '';
                primary.href = '#download';
                label.textContent = tr('hero.download');
            }
        });
        if (!release)
            return;
        document.querySelectorAll('[data-dl]').forEach(function (a) {
            var key = a.dataset.dl === 'primary' ? a.dataset.target : a.dataset.dl;
            var asset = key && release.assets.find(function (x) { return MATCH[key].test(x.name); });
            if (asset)
                a.href = asset.browser_download_url;
        });
        var version = release.tag_name.replace(/^v/, '');
        document.querySelectorAll('[data-version]').forEach(function (el) { el.textContent = 'v' + version; });
        document.querySelectorAll('[data-version-line]').forEach(function (el) { el.textContent = tr('dl.version', { v: version }); });
    }
    function loadRelease() {
        if (!window.fetch)
            return;
        fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
            if (data && Array.isArray(data.assets)) {
                release = data;
                renderDownloads();
            }
        })
            .catch(function () { });
    }
    // --- language: saved choice, else the browser's -----------------------------
    function storedLang() {
        try {
            return localStorage.getItem('graphite-site-lang');
        }
        catch (e) {
            return null;
        }
    }
    function browserLang() {
        var langs = navigator.languages || [navigator.language || 'en'];
        for (var i = 0; i < langs.length; i++) {
            var l = String(langs[i]).toLowerCase();
            if (l.indexOf('pt') === 0)
                return 'pt';
            if (l.indexOf('es') === 0)
                return 'es';
            if (l.indexOf('en') === 0)
                return 'en';
        }
        return 'en';
    }
    document.getElementById('lang').addEventListener('change', function (e) {
        try {
            localStorage.setItem('graphite-site-lang', e.target.value);
        }
        catch (err) { }
        apply(e.target.value);
        // Keep the language in the address, so a shared link opens in it.
        try {
            var u = new URL(location.href);
            if (lang === 'en')
                u.searchParams.delete('lang');
            else
                u.searchParams.set('lang', lang);
            history.replaceState(null, '', u.pathname + u.search + u.hash);
        }
        catch (err) { }
    });
    // --- hero: typed database names ---------------------------------------------
    var NAMES = ['PostgreSQL', 'MongoDB', 'MySQL', 'Redis', 'DynamoDB', 'SQL Server', 'ClickHouse', 'Oracle', 'Cassandra', 'SQLite', 'Snowflake', 'SurrealDB', 'DuckDB', 'BigQuery'];
    var typed = document.querySelector('[data-typed]');
    if (typed && !reduced) {
        var n = 0;
        var pos = NAMES[0].length;
        var deleting = true;
        var tick = function () {
            if (deleting) {
                pos--;
                if (pos === 0) {
                    deleting = false;
                    n = (n + 1) % NAMES.length;
                }
            }
            else {
                pos++;
            }
            typed.textContent = NAMES[n].slice(0, pos);
            var delay = deleting ? 45 : 85;
            if (!deleting && pos === NAMES[n].length) {
                deleting = true;
                delay = 1900;
            }
            setTimeout(tick, delay);
        };
        setTimeout(tick, 2200);
    }
    // --- hero: screenshot tabs (auto-advance until the visitor picks one) ---------
    var tabs = Array.prototype.slice.call(document.querySelectorAll('[data-shot]'));
    var timer = null; // (clearInterval(null) does nothing)
    function show(name) {
        tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.shot === name)); });
        document.querySelectorAll('[data-shot-img]').forEach(function (img) { img.hidden = img.dataset.shotImg !== name; });
    }
    tabs.forEach(function (b, i) {
        b.addEventListener('click', function () { clearInterval(timer); show(b.dataset.shot); });
        b.addEventListener('keydown', function (e) {
            var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!d)
                return;
            var next = tabs[(i + d + tabs.length) % tabs.length];
            clearInterval(timer);
            show(next.dataset.shot);
            next.focus();
        });
    });
    if (tabs.length && !reduced && 'IntersectionObserver' in window) {
        var stage = document.querySelector('.stage');
        var visible = false;
        new IntersectionObserver(function (es) { visible = es[0].isIntersecting; }).observe(stage);
        timer = setInterval(function () {
            if (!visible || document.hidden)
                return;
            var i = tabs.findIndex(function (b) { return b.getAttribute('aria-selected') === 'true'; });
            show(tabs[(i + 1) % tabs.length].dataset.shot);
        }, 5000);
    }
    // --- marquee: second copy for a seamless loop ---------------------------------
    var track = document.querySelector('.marquee-track');
    if (track && !reduced) {
        Array.prototype.slice.call(track.children).forEach(function (li) {
            var c = li.cloneNode(true);
            c.setAttribute('aria-hidden', 'true');
            track.appendChild(c);
        });
    }
    // --- scroll reveal ------------------------------------------------------------
    var items = document.querySelectorAll('.reveal');
    if ('IntersectionObserver' in window && !reduced) {
        var io = new IntersectionObserver(function (es) {
            es.forEach(function (e) {
                if (!e.isIntersecting)
                    return;
                e.target.classList.add('in');
                io.unobserve(e.target);
            });
        }, { rootMargin: '0px 0px -40px 0px' });
        items.forEach(function (el) {
            // Already on screen (a reload halfway down): show it right away.
            if (el.getBoundingClientRect().top < window.innerHeight)
                return el.classList.add('in');
            // Stagger siblings a little (cards in a grid).
            var sib = Array.prototype.indexOf.call(el.parentNode.children, el);
            if (el.classList.contains('card'))
                el.style.transitionDelay = Math.min(sib, 5) * 60 + 'ms';
            io.observe(el);
        });
    }
    else {
        items.forEach(function (el) { el.classList.add('in'); });
    }
    apply(urlLang() || storedLang() || browserLang());
    loadRelease();
})();
