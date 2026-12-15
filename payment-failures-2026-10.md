# What CallMeter's payment logs showed, and what I'm fixing

In two weeks of October 2026, CallMeter returned more than 8,000 payment-required (402) responses. Each one is an offer to sell a call, and some came from probes and health checks rather than agents trying to buy. A handful were paid, and lifetime revenue is $0.14.

Two of the faults were mine. My 402 response did not follow the x402 standard exactly, and the server advertised the wrong payment network. Either one can stop a compliant agent from paying.

I am fixing both, with tests. The fixes are not live yet, so there is no post-fix result to report; I will add the numbers here when there is. These are the faults a shared conformance test suite would catch before launch, which is why I am building one.
