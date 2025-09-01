(function () {
    if (window.bsfInterceptorLoaded) {
        return; // Prevent redefinition
    }
    window.bsfInterceptorLoaded = true;

    const SEAT_KEYWORDS = ["seatlayout", "seat-layout", "layout"];

    function isBmsSeatLayoutURL(url) {
        return url.includes("bookmyshow.com") && SEAT_KEYWORDS.some(k => url.toLowerCase().includes(k));
    }

    const originalFetch = window.fetch;
    window.fetch = function (...args) {
        const [url] = args;

        if (typeof url === "string" && isBmsSeatLayoutURL(url)) {
            return originalFetch(...args).then(response => {
                const clonedResponse = response.clone();
                clonedResponse.json().then(data => {
                    window.bestSeatFinderData = data;
                    window.dispatchEvent(
                        new CustomEvent("bsf_data_captured", { detail: { url, data } })
                    );
                }).catch(() => {});
                return response;
            });
        }

        return originalFetch(...args);
    };

    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this._bsf_url = url;
        return origOpen.call(this, method, url, ...rest);
    };

    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (...args) {
        this.addEventListener("load", function () {
            if (this._bsf_url && isBmsSeatLayoutURL(this._bsf_url)) {
                try {
                    const data = JSON.parse(this.responseText);
                    window.bestSeatFinderData = data;
                    window.dispatchEvent(
                        new CustomEvent("bsf_data_captured", { detail: { url: this._bsf_url, data } })
                    );
                } catch (e) {}
            }
        });
        return origSend.apply(this, args);
    };
})();