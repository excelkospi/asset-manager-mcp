# 직장인 자산관리 비서 MCP

2026 비 마이 에이전트 공모전 출품작 「직장인 자산관리 비서」가 쓰는 MCP 서버입니다. MCP Streamable HTTP(`POST /mcp`, JSON 응답)로 도구를 내줍니다. 외부 패키지는 쓰지 않습니다.

| 도구 | 하는 일 |
|---|---|
| get_asset_overview | 총자산, 오늘·누적 손익, 오늘 벤치마크, 자산 비중 막대그래프, 자산 배분, 업종, 오늘 히트맵, 손익 랭킹, 쏠림 진단 |
| rebalance_to_target | 목표 비중까지 종목별로 사고팔 금액과 주식 수 |
| get_dividend_plan | 연·월 배당금(세전·세후), 월별 흐름, 종목별 배당률, 월 배당 목표까지 필요한 금액, 배당 스노우볼 |
| import_excelkospi_assets | 엑셀코스피 회원 연결로 등록된 보유 종목 불러오기 |
| get_holdings_news | 보유 종목 오늘 등락과 뉴스 |
| get_holdings_schedule | 보유 종목 실적 발표·배당 일정 |
| get_stock_brief | 한 종목 상세 브리핑 |
| get_market_briefing | 오늘 시황 |
| get_investor_mood | 공포탐욕 지수, 엑셀코스피 이용자 매매 흐름, 실시간 채팅방 분위기 |
| get_savings_rates | 정기예금·적금 최고 금리 |
| get_apartment_price | 아파트 단지 최근 매매 실거래가 |

시세·배당·뉴스·일정·투자자 분위기는 엑셀코스피(https://excelkospi.ai) 공개 데이터입니다.

```sh
MCP_PORT=8000 node server.mjs
```
