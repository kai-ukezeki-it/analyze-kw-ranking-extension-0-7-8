"use strict";

// Configuration
var GLOBAL_CONFIG = {
  currentProcessId: 0,
  ajaxList: [],
};

// Throttling and backoff configuration to reduce bot detection risk
var THROTTLE_CONFIG = {
  // Concurrency caps
  maxConcurrent: {
    search: 8, // search result pages (higher throughput)
    dp: 3, // dp pages (ASIN variations)
  },
  minConcurrent: {
    search: 1,
    dp: 1,
  },
  // Random delay (jitter) before each request
  jitterMsMin: 30,
  jitterMsMax: 120,
  // Cooldown after a batch of requests
  cooldownEveryRequests: 100,
  cooldownMsMin: 1000,
  cooldownMsMax: 2000,
  // Backoff settings
  backoffInitialMs: 800,
  backoffMaxMs: 60000,
  consecutiveFailureCooldownThreshold: 5,
  maxRetriesPerRequest: 3,
  // Additional cooldown when many failures occur
  failureCooldownMs: 4000,
};

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

// A lightweight throttle manager for ajax GETs with concurrency, jitter, cooldown and backoff
var ThrottleManager = (function () {
  var active = { search: 0, dp: 0 };
  var queue = [];
  var inflight = [];
  var isAborting = false;
  var dynamicConcurrent = {
    search: THROTTLE_CONFIG.maxConcurrent.search,
    dp: THROTTLE_CONFIG.maxConcurrent.dp,
  };
  var totalRequestsSinceCooldown = 0;
  var coolingDownUntil = 0;
  var backoffUntil = 0;
  var backoffMs = 0;
  var consecutiveFailures = 0;
  var consecutiveSuccessesSinceBackoff = 0;

  function detectCaptcha(html) {
    if (!html || typeof html !== "string") return false;
    var lower = html.toLowerCase();
    // Strong signals of Amazon captcha page
    if (lower.indexOf("robot check") !== -1) return true;
    if (lower.indexOf("validatecaptcha") !== -1) return true;
    if (lower.indexOf("captchacharacters") !== -1) return true;
    // Require both the word 'captcha' and a specific phrase to avoid false positives
    if (
      lower.indexOf("captcha") !== -1 &&
      (lower.indexOf("enter the characters") !== -1 ||
        lower.indexOf("type the characters") !== -1)
    ) {
      return true;
    }
    // JP specific phrasing combined with 'captcha'
    if (
      lower.indexOf("captcha") !== -1 &&
      (lower.indexOf("画像に表示されている文字") !== -1 ||
        lower.indexOf("以下の文字を入力") !== -1)
    ) {
      return true;
    }
    return false;
  }

  function scheduleTryDispatch() {
    setTimeout(tryDispatch, 50);
  }

  function tryDispatch() {
    var now = Date.now();
    if (isAborting || coolingDownUntil > now || backoffUntil > now) {
      scheduleTryDispatch();
      return;
    }
    // Dispatch while below concurrency
    for (var i = 0; i < queue.length; i++) {
      var task = queue[i];
      if (active[task.type] >= dynamicConcurrent[task.type]) continue;
      // Remove from queue and run
      queue.splice(i, 1);
      runTask(task);
      // restart loop since queue changed
      i = -1;
    }
  }

  function adjustOnSuccess() {
    consecutiveFailures = 0;
    consecutiveSuccessesSinceBackoff += 1;
    // Heal backoff
    if (consecutiveSuccessesSinceBackoff >= 5) {
      backoffMs = 0;
      backoffUntil = 0;
      consecutiveSuccessesSinceBackoff = 0;
      // Gradually restore concurrency towards max
      dynamicConcurrent.search = Math.min(
        dynamicConcurrent.search + 1,
        THROTTLE_CONFIG.maxConcurrent.search
      );
    }
  }

  function adjustOnFailure() {
    consecutiveFailures += 1;
    consecutiveSuccessesSinceBackoff = 0;
    // Exponential backoff
    backoffMs =
      backoffMs > 0
        ? Math.min(backoffMs * 2, THROTTLE_CONFIG.backoffMaxMs)
        : THROTTLE_CONFIG.backoffInitialMs;
    backoffUntil = Date.now() + backoffMs;
    // Reduce concurrency one notch for search (dp stays at 1)
    dynamicConcurrent.search = Math.max(
      THROTTLE_CONFIG.minConcurrent.search,
      dynamicConcurrent.search - 1
    );
    // Enter cooldown if too many failures
    if (consecutiveFailures >= THROTTLE_CONFIG.consecutiveFailureCooldownThreshold) {
      // fixed 5s cooldown when repeated failures occur
      coolingDownUntil = Date.now() + (THROTTLE_CONFIG.failureCooldownMs || 5000);
      consecutiveFailures = 0; // reset
    }
  }

  function afterRequest() {
    totalRequestsSinceCooldown += 1;
    if (
      totalRequestsSinceCooldown % THROTTLE_CONFIG.cooldownEveryRequests === 0
    ) {
      var cd = randomBetween(
        THROTTLE_CONFIG.cooldownMsMin,
        THROTTLE_CONFIG.cooldownMsMax
      );
      coolingDownUntil = Date.now() + cd;
    }
  }

  function runTask(task) {
    active[task.type] += 1;
    var jitter = randomBetween(
      THROTTLE_CONFIG.jitterMsMin,
      THROTTLE_CONFIG.jitterMsMax
    );
    sleep(jitter)
      .then(function () {
        return new Promise(function (resolve, reject) {
          var finalUrl = task.url;
          if (typeof task.data === "string" && task.data.length > 0) {
            finalUrl += (finalUrl.indexOf("?") === -1 ? "?" : "&") + task.data;
          }
          var jq = $.ajax({
      type: "GET",
            url: finalUrl,
            timeout: 15000,
            success: function (resp) {
              resolve(resp);
            },
            error: function (xhr) {
              reject(xhr);
            },
          });
          inflight.push(jq);
        });
      })
      .then(function (html) {
        active[task.type] -= 1;
        afterRequest();
        // prune inflight to keep only active XHRs (readyState 1-3)
        inflight = inflight.filter(function (x) {
          try {
            return x && x.readyState > 0 && x.readyState < 4;
          } catch (e) {
            return false;
          }
        });
        if (detectCaptcha(html)) {
          // treat as failure to trigger backoff
          adjustOnFailure();
          if (task.retries < THROTTLE_CONFIG.maxRetriesPerRequest) {
            task.retries += 1;
            queue.push(task);
          } else {
            task.reject(new Error("Captcha detected"));
          }
        } else {
          adjustOnSuccess();
          task.resolve(html);
        }
        scheduleTryDispatch();
      })
      .catch(function (err) {
        active[task.type] -= 1;
        afterRequest();
        // prune inflight to keep only active XHRs (readyState 1-3)
        inflight = inflight.filter(function (x) {
          try {
            return x && x.readyState > 0 && x.readyState < 4;
          } catch (e) {
            return false;
          }
        });
        if (!isAborting) {
          adjustOnFailure();
          if (task.retries < THROTTLE_CONFIG.maxRetriesPerRequest) {
            task.retries += 1;
            queue.push(task);
          } else {
            task.reject(err);
          }
        } else {
          task.reject(err);
        }
        scheduleTryDispatch();
      });
  }

  function enqueue(type, url, data) {
    return new Promise(function (resolve, reject) {
      queue.push({
        type: type,
        url: url,
        data: data,
        resolve: resolve,
        reject: reject,
        retries: 0,
      });
      tryDispatch();
    });
  }

  function abortAll() {
    isAborting = true;
    // clear pending tasks and abort inflight XHRs
    queue.length = 0;
    inflight.forEach(function (jq) {
      try {
        jq && jq.abort && jq.abort();
      } catch (e) {}
    });
    inflight.length = 0;
  }

  function reset() {
    isAborting = false;
    queue.length = 0;
    backoffUntil = 0;
    backoffMs = 0;
    coolingDownUntil = 0;
    totalRequestsSinceCooldown = 0;
    consecutiveFailures = 0;
    consecutiveSuccessesSinceBackoff = 0;
    dynamicConcurrent.search = THROTTLE_CONFIG.maxConcurrent.search;
    dynamicConcurrent.dp = THROTTLE_CONFIG.maxConcurrent.dp;
  }

  return { enqueue: enqueue, abortAll: abortAll, reset: reset };
})();

function throttleGet(type, url, data) {
  return ThrottleManager.enqueue(type, url, data);
}

// Get ASIN variations (parent and child ASINs)
function getAsinVariations(asin, country) {
  return new Promise(function (resolve, reject) {
    if (!asin || asin.length === 0) {
      resolve([]);
      return;
    }
    throttleGet(
      "dp",
      "https://www.amazon." + country + "/dp/" + encodeURIComponent(asin)
    )
      .then(function (response) {
        var variations = [];
        try {
          // Try to get dimension variations
          var dimensionMatch = response.match(/dimensionToAsinMap" :(.*)\n/);
          if (dimensionMatch) {
            var dimensionMap = dimensionMatch[1].split("}")[0] + "}";
            var parsed = JSON.parse(dimensionMap);
            variations = Object.values(parsed);
          }

          // Try to get parent ASIN
          var parentMatch = response.match(/parentAsin" : "(.*)",\n/);
          if (parentMatch && parentMatch[1]) {
            variations.push(parentMatch[1]);
          }
        } catch (e) {
          // Ignore parsing errors
        }

        // Always include the original ASIN
        variations.push(asin);

        // Remove duplicates
        var unique = variations.filter(function (v, i, a) {
          return a.indexOf(v) === i;
        });

        resolve(unique);
      })
      .catch(function () {
        // Fallback to using the input ASIN only instead of hard error
        resolve([asin]);
      });
  });
}

// Get rank for a keyword
function getRankForKeyword(
  asinVariations,
  keyword,
  country,
  maxPages,
  checkVariations
) {
  maxPages = maxPages || 20;

  return new Promise(function (resolve) {
    if (asinVariations[0] === "ERROR") {
      resolve("ASIN取得エラー");
      return;
    }

    // Use only the first ASIN if not checking variations
    var asinsToCheck = checkVariations
      ? asinVariations
      : [asinVariations[asinVariations.length - 1]];

    function searchPage(page, totalPosition) {
      throttleGet(
        "search",
        "https://www.amazon." + country + "/s/",
        "field-keywords=" + encodeURIComponent(keyword) + "&page=" + page
      )
        .then(function (response) {
          var $html = $($.parseHTML(response));
          var position = 0;
          var found = false;
          var foundAsin = null;
          var foundPositionInPage = 0;

          // Find all product results
          var results = $html
            .find("[data-component-type='s-search-result']")
                                    .get()
            .filter(function (el) {
              // Filter out sponsored products and special sections
              return (
                $(el).find(".s-sponsored-header").length === 0 &&
                !$(el)
                                          .text()
                                          .toLowerCase()
                                          .match(
                    /Sponsored|Gesponsert|Gesponsord|Sponsorowane|Sponsorlu|Sponzorováno|Sponsorisé|Patrocinado|Sponsorizzato|商品推广|スポンサー/gi
                  )
              );
            });

          // Check each result
          results.forEach(function (el) {
            // increment position as we traverse products on this page
            position++;
            if (!found) {
              var resultAsin = $(el).attr("data-asin");
              if (asinsToCheck.includes(resultAsin)) {
                found = true;
                foundAsin = resultAsin;
                foundPositionInPage = position; // capture first match position
              }
            }
          });

          if (found) {
            var finalPosition = totalPosition + (foundPositionInPage || position);
            resolve(finalPosition.toString());
          } else if (page >= maxPages) {
            resolve("Not in top 300");
                                } else {
            // Check next page
            searchPage(page + 1, totalPosition + results.length);
          }
        })
        .catch(function () {
          resolve("Error");
        });
    }

    searchPage(1, 0);
  });
}

// Main processing function
function processMultipleAsins() {
  var progressBar = $("#progress-bar");
  var progressText = $("#progress-bar-text");

  // Clear any existing results in the table
  if ($.fn.DataTable.isDataTable("#datatable")) {
    $("#datatable").DataTable().clear().destroy();
    $("#datatable").empty();
    // Recreate table header
    $("#datatable").html(
      '<thead><tr><th>Ranked ASIN</th><th>Keyword</th><th>Rank</th></tr></thead>'
    );
  }

  // reset throttle state at the start of a new run
  if (typeof ThrottleManager.reset === "function") {
    ThrottleManager.reset();
  }

  // Initialize DataTable empty so incremental rows and Copy work mid-run
  displayResults([]);

  // Parse ASINs
  var asinInput = $("#asin").val().trim();
  var asinList = [];
  try {
    asinList = JSON.parse(asinInput);
    if (!Array.isArray(asinList)) {
      throw new Error("Not an array");
    }
  } catch (err) {
    // Treat as newline-separated list
    asinList = asinInput
      .split(/\n/)
      .map(function (a) {
        return a.trim();
      })
      .filter(function (a) {
        return a.length > 0;
      });
  }

  // Parse Keywords
  var kwInput = $("#keywords").val().trim();
  var kwList = [];
  try {
    kwList = JSON.parse(kwInput);
    if (!Array.isArray(kwList) || (kwList.length > 0 && !Array.isArray(kwList[0]))) {
      throw new Error("Not a 2D array");
    }
  } catch (err) {
    alert(
      'Keywords must be entered as a 2D array in JSON format. Example: [["keyword1","keyword2"],["keyword3","keyword4"]]'
    );
    $("#search-btn").prop("disabled", false);
    $("#search-btn").html("Check Ranking");
    return;
  }

  // Validate input
  if (asinList.length === 0 || kwList.length === 0) {
    alert("Please enter both ASINs and Keywords");
    $("#search-btn").prop("disabled", false);
    $("#search-btn").html("Check Ranking");
    return;
  }

  if (asinList.length !== kwList.length) {
    alert("Number of ASIN groups must match number of keyword groups");
    $("#search-btn").prop("disabled", false);
    $("#search-btn").html("Check Ranking");
    return;
  }

  // Start processing
  $("#search-btn").prop("disabled", true);
  $("#search-btn").html("Processing...");
  progressText.html("0%");
  progressBar.width("0%");

  var country = $("#country").val();
  var checkVariations = $("#check-rank").is(":checked");
  var allResults = [];
  var currentAsinIndex = 0;

  // Process each ASIN with its keywords
  function processNextAsin() {
    if (currentAsinIndex >= asinList.length) {
      // All done
      displayResults(allResults);
      $("#search-btn").prop("disabled", false);
      $("#search-btn").html("Check Ranking");
      progressText.html("Finished!");
      progressBar.width("100%");
      return;
    }

    var currentAsin = asinList[currentAsinIndex];
    var currentKeywords = kwList[currentAsinIndex];

    // Get ASIN variations
    getAsinVariations(currentAsin, country).then(function (variations) {
      var keywordPromises = currentKeywords.map(function (keyword) {
        return getRankForKeyword(variations, keyword, country, 15, checkVariations);
      });

      Promise.all(keywordPromises).then(function (ranks) {
        // Add results for this ASIN - maintain input order
        var rowsToAdd = [];
        for (var i = 0; i < currentKeywords.length; i++) {
          var row = [currentAsin, currentKeywords[i], ranks[i]];
          allResults.push(row);
          rowsToAdd.push(row);
        }

        // Append new rows to the table without full re-init
        if ($.fn.DataTable.isDataTable('#datatable')) {
          var dt = $('#datatable').DataTable();
          dt.rows.add(rowsToAdd).draw(false);
        }

        // Process next ASIN
        currentAsinIndex++;

        // Update progress after completing current ASIN
        var progress = Math.round((currentAsinIndex / asinList.length) * 100);
        progressText.html(progress + "%");
        progressBar.width(progress + "%");

        processNextAsin();
      });
    });
  }

  processNextAsin();
}

// Display results in table
function displayResults(results) {
  var table = $("#datatable").DataTable({
    destroy: true,
          dom: "Bfrtip",
          buttons: [
      { extend: "excelHtml5", title: "Keyword_Rankings" },
      { extend: "csvHtml5", title: "Keyword_Rankings" },
      { extend: "copyHtml5", title: null, text: "Copy" },
    ],
    data: results,
    columns: [
      { title: "Ranked ASIN" },
      { title: "Keyword" },
      { title: "Rank" },
    ],
    columnDefs: [{ orderable: false, targets: [0, 1, 2] }], // disable sort completely
    paging: false,
    ordering: false, // keep input order
    order: [], // no initial sort
  });
}

// Initialize on document ready
$(document).ready(function () {
  // Hide all login-related UI elements
  $("#login-box").hide();
  $("#userinfo-box").hide();
  $(".btn-amz-upgrade").hide();
  $(".tips-unlogin-box").hide();
  $(".tips-login-unsubscriber-box").hide();
  $(".tips-login-subscriber-box").hide();
  $(".amz_notSubscribe_table_data").hide();

  // Setup event handlers
  $("#reset-btn").click(function () {
    $("#asin").val("");
    $("#keywords").val("");
    $("#progress-bar-text").html("0%");
    $("#progress-bar").width("0%");

    // Clear table results as well
    if ($.fn.DataTable.isDataTable("#datatable")) {
      $("#datatable").DataTable().clear().destroy();
      $("#datatable").empty();
      $("#datatable").html(
        '<thead><tr><th>Ranked ASIN</th><th>Keyword</th><th>Rank</th></tr></thead>'
      );
    }
  });

  $("#search-btn").click(function () {
    // Clear previous results if table exists
    if ($.fn.DataTable.isDataTable("#datatable")) {
      $("#datatable").DataTable().clear().destroy();
      $("#datatable").empty(); // Remove all table content
      // Recreate table header
      $("#datatable").html(
        '<thead><tr><th>Ranked ASIN</th><th>Keyword</th><th>Rank</th></tr></thead>'
      );
    }

    // reset throttle state at a new run
    if (typeof ThrottleManager.reset === "function") {
      ThrottleManager.reset();
    }

    processMultipleAsins();
  });

  // Copy current table to clipboard (TSV) without stopping processing
  $("#copy-btn").click(function () {
    try {
      if ($.fn.DataTable.isDataTable('#datatable')) {
        var dt = $('#datatable').DataTable();
        var data = dt.rows({ search: 'applied' }).data().toArray();
        var lines = data.map(function (row) { return row.join('\t'); });
        var tsv = ['Ranked ASIN\tKeyword\tRank'].concat(lines).join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(tsv);
        }
      }
    } catch (e) { /* no-op */ }
  });

  $("#cancel-btn").click(function () {
    // Abort current processing via throttle manager
    if (typeof ThrottleManager.abortAll === "function") {
      ThrottleManager.abortAll();
    }
    $("#search-btn").prop("disabled", false);
    $("#search-btn").html("Check Ranking");
    $("#progress-bar").css("backgroundColor", "red");
  });

  // Initialize tooltips
  $('[data-toggle="tooltip"]').tooltip();
});
