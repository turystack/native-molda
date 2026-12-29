import Foundation
import Testing
@testable import MoldaRuntime

// MARK: - Fixtures shaped like generated code

enum PetStatus: OpenEnum {
    case available, pending, sold
    case unknown(String)

    static let knownCases: [PetStatus] = [.available, .pending, .sold]

    var rawValue: String {
        switch self {
        case .available: "available"
        case .pending: "pending"
        case .sold: "sold"
        case .unknown(let rawValue): rawValue
        }
    }

    var labelKey: String {
        switch self {
        case .available: "pet.enums.PetStatus.available"
        case .pending: "pet.enums.PetStatus.pending"
        case .sold: "pet.enums.PetStatus.sold"
        case .unknown: OpenEnumLabel.unknownKey
        }
    }
}

enum Priority: OpenEnum {
    case low, high
    case unknown(Int)

    static let knownCases: [Priority] = [.low, .high]

    var rawValue: Int {
        switch self {
        case .low: 1
        case .high: 2
        case .unknown(let rawValue): rawValue
        }
    }

    var labelKey: String {
        switch self {
        case .low: "pet.enums.Priority.low"
        case .high: "pet.enums.Priority.high"
        case .unknown: OpenEnumLabel.unknownKey
        }
    }
}

struct Pet: Codable, Hashable {
    var name: String
    var status: PetStatus
}

struct PetPatch: Codable, Equatable {
    var nickname: Field<String>
    var age: Field<Int>
    var birthDate: Field<CalendarDate>
    var paidAt: Field<Date>

    init(nickname: Field<String> = .absent, age: Field<Int> = .absent, birthDate: Field<CalendarDate> = .absent, paidAt: Field<Date> = .absent) {
        self.nickname = nickname
        self.age = age
        self.birthDate = birthDate
        self.paidAt = paidAt
    }

    enum CodingKeys: String, CodingKey {
        case nickname
        case age
        case birthDate = "birth_date"
        case paidAt = "paid_at"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        nickname = try container.decodeField(String.self, forKey: .nickname)
        age = try container.decodeField(Int.self, forKey: .age)
        birthDate = try container.decodeField(CalendarDate.self, forKey: .birthDate)
        paidAt = try container.decodeField(DateTimeFormat.self, forKey: .paidAt)
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(nickname, forKey: .nickname)
        try container.encode(age, forKey: .age)
        try container.encode(birthDate, forKey: .birthDate)
        try container.encode(paidAt, format: DateTimeFormat.self, forKey: .paidAt)
    }
}

/// A synthesized Codable: the `decode(Field<T>.self, forKey:)` overload must make a missing key absent.
struct SynthesizedPatch: Codable, Equatable {
    var nickname: Field<String>
}

struct Invoice: Codable, Equatable {
    var amount: Decimal
    var tax: Decimal?
    var issuedAt: Date
    var dueAt: Date?

    enum CodingKeys: String, CodingKey {
        case amount, tax
        case issuedAt = "issued_at"
        case dueAt = "due_at"
    }

    init(amount: Decimal, tax: Decimal?, issuedAt: Date, dueAt: Date?) {
        self.amount = amount
        self.tax = tax
        self.issuedAt = issuedAt
        self.dueAt = dueAt
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        amount = try container.decode(DecimalStringFormat.self, forKey: .amount)
        tax = try container.decodeIfPresent(DecimalFormat.self, forKey: .tax)
        issuedAt = try container.decode(DateTimeFormat.self, forKey: .issuedAt)
        dueAt = try container.decodeIfPresent(DateTimeFormat.self, forKey: .dueAt)
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(amount, format: DecimalStringFormat.self, forKey: .amount)
        try container.encodeIfPresent(tax, format: DecimalFormat.self, forKey: .tax)
        try container.encode(issuedAt, format: DateTimeFormat.self, forKey: .issuedAt)
        try container.encodeIfPresent(dueAt, format: DateTimeFormat.self, forKey: .dueAt)
    }
}

// MARK: - JSONValue

@Suite("JSONValue")
struct JSONValueTests {
    @Test func decodesEveryKind() throws {
        let value = try JSONDecoder().decode(JSONValue.self, from: json(#"{"a":null,"b":true,"c":9007199254740993,"d":1.5,"e":"x","f":[1,"y"],"g":{"h":false}}"#))
        #expect(value["a"] == .null)
        #expect(value["b"] == .bool(true))
        #expect(value["c"] == .integer(9_007_199_254_740_993))
        #expect(value["d"] == .number(1.5))
        #expect(value["e"] == .string("x"))
        #expect(value["f"] == [1, "y"])
        #expect(value["g"]?["h"]?.boolValue == false)
        #expect(value["f"]?[1]?.stringValue == "y")
        #expect(value["f"]?[5] == nil)
    }

    @Test func roundTrips() throws {
        let value: JSONValue = ["id": 1, "tags": ["a", nil], "price": 2.5, "ok": true]
        let decoded = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
        #expect(decoded == value)
    }

    @Test func accessorsConvert() {
        #expect(JSONValue.number(3).integerValue == 3)
        #expect(JSONValue.number(3.5).integerValue == nil)
        #expect(JSONValue.integer(4).doubleValue == 4)
        #expect(JSONValue.string("x").integerValue == nil)
        #expect(JSONValue.null.isNull)
        #expect(JSONValue.object([:]).objectValue == [:])
    }

    @Test func decodesAsATypeAndFromAnEncodable() throws {
        let value: JSONValue = ["name": "Rex", "status": "sold"]
        #expect(try value.decode(as: Pet.self) == Pet(name: "Rex", status: .sold))
        #expect(try JSONValue(encoding: Pet(name: "Mia", status: .unknown("lost"))) == ["name": "Mia", "status": "lost"])
    }

    @Test func readsADiscriminatorWithoutConsumingTheValue() throws {
        struct Probe: Decodable {
            let kind: String?
            let payload: JSONValue
            init(from decoder: any Decoder) throws {
                kind = try decoder.discriminatorValue(forKey: "type")
                payload = try JSONValue(from: decoder)
            }
        }
        let probe = try JSONDecoder().decode(Probe.self, from: json(#"{"type":"lizard","legs":4}"#))
        #expect(probe.kind == "lizard")
        #expect(probe.payload["legs"] == 4)
        let missing = try JSONDecoder().decode(Probe.self, from: json(#"{"legs":4}"#))
        #expect(missing.kind == nil)
    }
}

// MARK: - OpenEnum

@Suite("OpenEnum")
struct OpenEnumTests {
    @Test func knownValuesRoundTrip() throws {
        let pet = try JSONDecoder().decode(Pet.self, from: json(#"{"name":"Rex","status":"pending"}"#))
        #expect(pet.status == .pending)
        #expect(pet.status.isKnown)
        #expect(try encodedJSON(pet) == #"{"name":"Rex","status":"pending"}"#)
    }

    @Test func unknownValueRoundTripsWithoutThrowing() throws {
        let pet = try JSONDecoder().decode(Pet.self, from: json(#"{"name":"Rex","status":"adopted"}"#))
        #expect(pet.status == .unknown("adopted"))
        #expect(!pet.status.isKnown)
        #expect(pet.status.rawValue == "adopted")
        #expect(try encodedJSON(pet) == #"{"name":"Rex","status":"adopted"}"#)
    }

    @Test func rawValueInitNeverFailsAndPrefersTheKnownCase() {
        #expect(PetStatus(rawValue: "sold") == .sold)
        #expect(PetStatus(rawValue: "") == .unknown(""))
        #expect(PetStatus(rawValue: "Sold") == .unknown("Sold"))
    }

    @Test func resolvedFallsBackOnlyWhenUnknown() {
        #expect(PetStatus.sold.resolved(fallback: .available) == .sold)
        #expect(PetStatus.unknown("lost").resolved(fallback: .available) == .available)
    }

    @Test func integerEnumsRoundTrip() throws {
        let values = try JSONDecoder().decode([Priority].self, from: json("[1,2,7]"))
        #expect(values == [.low, .high, .unknown(7)])
        #expect(try encodedJSON(values) == "[1,2,7]")
        #expect(Priority.knownRawValues == [1, 2])
    }

    @Test func wrongJSONTypeStillFails() {
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(PetStatus.self, from: json("3"))
        }
    }
}

// MARK: - Field

@Suite("Field")
struct FieldTests {
    @Test func encodeOmitsAbsentAndWritesNull() throws {
        let patch = PetPatch(nickname: .value("Rex"), age: .null)
        #expect(try encodedJSON(patch) == #"{"age":null,"nickname":"Rex"}"#)
        #expect(try encodedJSON(PetPatch()) == "{}")
    }

    @Test func decodeTellsMissingFromNull() throws {
        let patch = try JSONDecoder().decode(PetPatch.self, from: json(#"{"nickname":null,"birth_date":"2020-02-29","paid_at":"2024-05-17T10:00:00Z"}"#))
        #expect(patch.nickname == .null)
        #expect(patch.age == .absent)
        #expect(patch.birthDate == .value(CalendarDate(year: 2020, month: 2, day: 29)!))
        #expect(patch.paidAt == .value(Date(timeIntervalSince1970: 1_715_940_000)))
    }

    @Test func roundTripsEveryState() throws {
        let patch = PetPatch(nickname: .null, age: .value(3), birthDate: .absent, paidAt: .value(Date(timeIntervalSince1970: 0)))
        let decoded = try JSONDecoder().decode(PetPatch.self, from: JSONEncoder().encode(patch))
        #expect(decoded == patch)
    }

    @Test func synthesizedCodableUsesTheFieldRules() throws {
        #expect(try JSONDecoder().decode(SynthesizedPatch.self, from: json("{}")) == SynthesizedPatch(nickname: .absent))
        #expect(try JSONDecoder().decode(SynthesizedPatch.self, from: json(#"{"nickname":null}"#)) == SynthesizedPatch(nickname: .null))
        #expect(try JSONDecoder().decode(SynthesizedPatch.self, from: json(#"{"nickname":"a"}"#)) == SynthesizedPatch(nickname: .value("a")))
        #expect(try encodedJSON(SynthesizedPatch(nickname: .absent)) == "{}")
        #expect(try encodedJSON(SynthesizedPatch(nickname: .null)) == #"{"nickname":null}"#)
    }

    @Test func accessorsAndMap() {
        #expect(Field("a").value == "a")
        #expect(Field<String>(nil) == .null)
        #expect(Field<Int>.absent.isAbsent)
        #expect(Field<Int>.null.isNull)
        #expect(Field.value(2).map { $0 * 2 } == .value(4))
        #expect(Field<Int>.null.map { $0 * 2 } == .null)
    }

    @Test func wrongTypeUnderAKeyStillFails() {
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(PetPatch.self, from: json(#"{"age":"three"}"#))
        }
    }
}

// MARK: - CalendarDate

@Suite("CalendarDate")
struct CalendarDateTests {
    @Test func readsAndWritesTheWireForm() throws {
        let date = try #require(CalendarDate("1990-05-17"))
        #expect(date.year == 1990 && date.month == 5 && date.day == 17)
        #expect(date.description == "1990-05-17")
        #expect(CalendarDate(year: 1, month: 1, day: 1)?.description == "0001-01-01")
    }

    @Test(arguments: ["2024-02-29", "2000-02-29", "9999-12-31", "0001-01-01", "2023-04-30"])
    func acceptsRealDays(_ text: String) {
        #expect(CalendarDate(text)?.description == text)
    }

    @Test(arguments: [
        "2023-02-29", "1900-02-29", "2024-13-01", "2024-00-10", "2024-04-31", "2024-01-00",
        "0000-01-01", "2024-1-01", "24-01-01", "2024/01/01", "+024-01-01", "2024-01-01T00:00:00Z", "", " 2024-01-01",
    ])
    func rejectsAnythingElse(_ text: String) {
        #expect(CalendarDate(text) == nil)
    }

    @Test func comparesByDay() throws {
        let dates = ["2024-01-02", "2023-12-31", "2024-01-01"].compactMap(CalendarDate.init)
        #expect(dates.sorted().map(\.description) == ["2023-12-31", "2024-01-01", "2024-01-02"])
        #expect(try #require(CalendarDate("2024-02-01")) > #require(CalendarDate("2024-01-31")))
    }

    @Test func codableFailsOnAnInvalidDay() throws {
        #expect(try JSONDecoder().decode([CalendarDate].self, from: json(#"["2024-02-29"]"#)) == [CalendarDate(year: 2024, month: 2, day: 29)!])
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode([CalendarDate].self, from: json(#"["2023-02-29"]"#))
        }
        #expect(try encodedJSON([CalendarDate(year: 2024, month: 3, day: 9)!]) == #"["2024-03-09"]"#)
    }

    @Test func convertsToAndFromAnInstantInAZone() throws {
        let saoPaulo = try #require(TimeZone(identifier: "America/Sao_Paulo"))
        let instant = Date(timeIntervalSince1970: 1_715_904_000)  // 2024-05-17T00:00:00Z, still the 16th in São Paulo
        #expect(CalendarDate(date: instant, timeZone: saoPaulo).description == "2024-05-16")
        #expect(CalendarDate(date: instant, timeZone: TimeZone(identifier: "UTC")!).description == "2024-05-17")
        let midnight = try #require(CalendarDate("2024-05-17")).date(in: TimeZone(identifier: "UTC")!)
        #expect(midnight == instant)
    }
}

// MARK: - Date-time

@Suite("DateTimeFormat")
struct DateTimeFormatTests {
    @Test(arguments: [
        ("2024-05-17T10:00:00Z", 1_715_940_000.0),
        ("2024-05-17T10:00:00.123Z", 1_715_940_000.123),
        ("2024-05-17T10:00:00.5Z", 1_715_940_000.5),
        ("2024-05-17T10:00:00.123456789Z", 1_715_940_000.123456789),
        ("2024-05-17T07:00:00-03:00", 1_715_940_000.0),
        ("2024-05-17T13:30:00.250+03:30", 1_715_940_000.25),
        ("2024-05-17t10:00:00z", 1_715_940_000.0),
        ("1969-12-31T23:59:59Z", -1.0),
    ])
    func parsesWithAndWithoutFractions(_ text: String, _ seconds: Double) throws {
        let date = try #require(DateTimeFormat.parse(text))
        #expect(abs(date.timeIntervalSince1970 - seconds) < 0.000_001)
    }

    @Test(arguments: [
        "2024-05-17", "2024-05-17T10:00:00", "2024-05-17T10:00Z", "2024-05-17T24:00:00Z", "2024-02-30T10:00:00Z",
        "2024-05-17T10:00:00.Z", "2024-05-17T10:00:00+0300", "2024-05-17T10:00:00Z ", "2024-05-17 10:00:00Z", "yesterday",
    ])
    func rejectsWhatIsNotRFC3339(_ text: String) {
        #expect(DateTimeFormat.parse(text) == nil)
    }

    @Test func writesUTCWithMilliseconds() {
        #expect(DateTimeFormat.string(from: Date(timeIntervalSince1970: 1_715_940_000)) == "2024-05-17T10:00:00.000Z")
        #expect(DateTimeFormat.string(from: Date(timeIntervalSince1970: 1_715_940_000.123)) == "2024-05-17T10:00:00.123Z")
        #expect(DateTimeFormat.string(from: Date(timeIntervalSince1970: -0.5)) == "1969-12-31T23:59:59.500Z")
        #expect(DateTimeFormat.string(from: Date(timeIntervalSince1970: 951_782_400)) == "2000-02-29T00:00:00.000Z")
    }

    @Test func roundTripsThroughAModel() throws {
        let invoice = try JSONDecoder().decode(Invoice.self, from: json(#"{"amount":"10.50","issued_at":"2024-05-17T10:00:00Z","due_at":"2024-05-18T10:00:00.250-00:00"}"#))
        #expect(invoice.issuedAt == Date(timeIntervalSince1970: 1_715_940_000))
        #expect(invoice.dueAt == Date(timeIntervalSince1970: 1_716_026_400.25))
        #expect(invoice.tax == nil)
        #expect(try encodedJSON(invoice) == #"{"amount":"10.5","due_at":"2024-05-18T10:00:00.250Z","issued_at":"2024-05-17T10:00:00.000Z"}"#)
    }

    @Test func invalidDateTimeFailsDecoding() {
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(Invoice.self, from: json(#"{"amount":"1","issued_at":"2024-05-17"}"#))
        }
    }

    @Test func arraysGoThroughWireFormatted() throws {
        let dates = try JSONDecoder().decode([WireFormatted<DateTimeFormat>].self, from: json(#"["1970-01-01T00:00:00Z","1970-01-01T00:00:01.5Z"]"#))
        #expect(dates.map(\.value) == [Date(timeIntervalSince1970: 0), Date(timeIntervalSince1970: 1.5)])
        #expect(try encodedJSON(dates) == #"["1970-01-01T00:00:00.000Z","1970-01-01T00:00:01.500Z"]"#)
    }
}

// MARK: - Decimal

@Suite("Decimal")
struct DecimalTests {
    private struct Price: Decodable {
        let value: Decimal
        init(from decoder: any Decoder) throws {
            value = try DecimalFormat.decode(from: decoder.singleValueContainer())
        }
    }

    @Test(arguments: [("19.99", "19.99"), ("\"19.99\"", "19.99"), ("0.1", "0.1"), ("-3", "-3"), ("\"1.5e3\"", "1500"), ("1e2", "100")])
    func readsNumbersAndStrings(_ wire: String, _ expected: String) throws {
        let price = try JSONDecoder().decode(Price.self, from: json(wire))
        #expect(price.value == Decimal(string: expected, locale: Locale(identifier: "en_US_POSIX")))
    }

    @Test func aStringKeepsEveryDigit() throws {
        let price = try JSONDecoder().decode(Price.self, from: json(#""12345678901234567890.123456789""#))
        #expect(DecimalParsing.string(from: price.value) == "12345678901234567890.123456789")
    }

    @Test(arguments: ["\"12abc\"", "\"\"", "\"1,5\"", "\" 1\"", "\"1.\"", "\".5\"", "true", "null"])
    func rejectsWhatIsNotANumber(_ wire: String) {
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(Price.self, from: json(wire))
        }
    }

    @Test func numberFormatWritesANumberAndStringFormatAString() throws {
        let invoice = Invoice(amount: Decimal(string: "19.99")!, tax: Decimal(string: "0.1")!, issuedAt: Date(timeIntervalSince1970: 0), dueAt: nil)
        #expect(try encodedJSON(invoice) == #"{"amount":"19.99","issued_at":"1970-01-01T00:00:00.000Z","tax":0.1}"#)
    }
}
