# Financial calculator

Run financial calculations and scenario comparisons using the user's current figures. Common scenarios include tax estimates, loans and refinancing, rent versus buy, retirement or investment projections, compensation offers, and large purchases.

1. Establish the decision, currency, period, jurisdiction, and inputs that affect the result. Use numbers the user already provided for this calculation. Use `ask_user_question` only for inputs that are missing and materially change the answer.
2. State any estimated inputs or simplifying assumptions. For a tax or regulatory figure that can change, confirm the jurisdiction and year and use `web_search` and `browse_web` to verify current official sources.
3. Run the calculation. Show the headline result, a breakdown, the key assumptions, and the one or two inputs with the largest effect. Use consistent units and compounding periods, and round only for display where possible.
4. When sensitivity matters, compare two or three realistic scenarios and hold other inputs constant. For example, compare a 15-year loan, a 30-year loan, and the user's current terms, or use 5-, 10-, and 15-year horizons for rent versus buy.

Use a small calculation script through `run_shell` when needed. Verify totals, signs, edge cases, and arithmetic before presenting them. Clearly distinguish an estimate from a known figure. Let the comparison inform the user's decision and avoid requesting account credentials or unrelated personal information.
