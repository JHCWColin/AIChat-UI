# Notes for creating prototypes

Resist the urge to add a title screen. Center the prototype within the viewport or let the responsive layout fill it with reasonable margins. Put the interaction the user asked to demonstrate on the first screen.

1. Identify the audience, the primary action, and the states that show whether it worked.
2. Reuse the existing project and components if the user supplies one. For a small standalone prototype, use an HTML file with inline styles and scripts when practical.
3. Make the primary flow work. Include loading, empty, error, or success states when they matter to the demonstration.
4. Use believable sample data and label simulated actions when they could otherwise be mistaken for real transactions or external writes.
5. Check viewport sizing, keyboard access, touch targets, and reduced motion. Run the project's build or tests when available.

Use CSS transitions or simple application state for lightweight interaction. If the work is a scripted motion piece with scenes and timings, load `animated-video` for the motion workflow.
