-- Banco do agente de testes com IA (PostgreSQL 14+).
-- O agente cria agente_docs sozinho; as views abaixo servem ao Grafana (AGT-1008) e a consultas de FinOps.

CREATE TABLE IF NOT EXISTS agente_docs (
  col        text        NOT NULL,
  id         text        NOT NULL,
  data       jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (col, id)
);
CREATE INDEX IF NOT EXISTS agente_docs_col ON agente_docs (col);
CREATE INDEX IF NOT EXISTS agente_docs_ledger_at ON agente_docs (((data->>'at')::bigint)) WHERE col = 'cost_ledger';

-- Custos: cada linha é um lançamento de IA, device ou infra
CREATE OR REPLACE VIEW v_custos AS
SELECT to_timestamp((data->>'at')::bigint / 1000.0)      AS quando,
       data->>'kind'                                      AS tipo,
       (data->>'usd')::numeric                            AS usd,
       data->>'runId'                                     AS execucao,
       coalesce(data->>'journey', '(sem jornada)')        AS jornada,
       data->>'platform'                                  AS plataforma,
       data->>'target'                                    AS alvo,
       data->>'task'                                      AS tarefa_ia,
       data->>'tier'                                      AS degrau,
       (data->>'inputTokens')::int                        AS tokens_entrada,
       (data->>'outputTokens')::int                       AS tokens_saida,
       (data->>'cachedTokens')::int                       AS tokens_cache,
       (data->>'minutes')::numeric                        AS minutos
FROM agente_docs WHERE col = 'cost_ledger';

CREATE OR REPLACE VIEW v_custo_por_jornada_mes AS
SELECT date_trunc('month', quando AT TIME ZONE 'America/Sao_Paulo') AS mes, jornada,
       count(DISTINCT execucao) AS execucoes,
       sum(usd) FILTER (WHERE tipo = 'ia') AS ia_usd,
       sum(usd) FILTER (WHERE tipo <> 'ia') AS device_usd,
       sum(usd) AS total_usd,
       sum(usd) / nullif(count(DISTINCT execucao), 0) AS usd_por_teste
FROM v_custos GROUP BY 1, 2;

-- Execuções e taxa de decisões sem IA
CREATE OR REPLACE VIEW v_execucoes AS
SELECT data->>'runId' AS execucao, data->>'kind' AS tipo, data->>'status' AS status, data->>'platform' AS plataforma,
       data->>'journey' AS jornada, data->>'objective' AS objetivo,
       to_timestamp((data->>'startedAt')::bigint / 1000.0) AS inicio,
       ((data->>'endedAt')::bigint - (data->>'startedAt')::bigint) / 1000.0 AS segundos,
       jsonb_array_length(data->'steps') AS passos,
       (SELECT count(*) FROM jsonb_array_elements(data->'steps') s WHERE s->>'decidedBy' NOT IN ('grafo','regra','nenhum')) AS passos_com_ia
FROM agente_docs WHERE col = 'runs';

CREATE OR REPLACE VIEW v_falhas AS
SELECT data->>'id' AS id, data->>'kind' AS tipo, data->>'screenId' AS tela, data->>'detail' AS detalhe,
       (data->>'occurrences')::int AS ocorrencias, coalesce(data->>'status', 'aberta') AS situacao,
       to_timestamp((data->>'at')::bigint / 1000.0) AS encontrada_em
FROM agente_docs WHERE col = 'findings';
