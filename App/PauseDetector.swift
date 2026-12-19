struct PauseDetector {
    var speech = 0.0
    var silence = 0.0

    mutating func add(_ voiced: Bool,_ dt:Double,_ threshold:Double) -> Bool {
        if voiced {
            speech += dt
            silence = 0
        } else {
            silence += dt
            if speech < 0.15 && silence > 0.22 { speech = 0 }
        }
        return speech >= 0.15 && silence >= threshold
    }
}
